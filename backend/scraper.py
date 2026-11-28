import inspect
import logging
import os
import sqlite3
import sys
import tempfile
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urljoin

import httpx
from bs4 import BeautifulSoup

import extractor
from seed_places import ensure_schema

BASE_URL = "https://www.dmc.gov.lk"

DMC_FEEDS = [
    {
        "source_system": "dmc_sitrep",
        "url": f"{BASE_URL}/index.php?option=com_dmcreports&view=reports&report_type_id=1&Itemid=273&limit=5&lang=en",
    },
    {
        "source_system": "meteo_advisory",
        "url": f"{BASE_URL}/index.php?option=com_dmcreports&view=reports&report_type_id=2&Itemid=274&limit=5&lang=en",
    },
    {
        "source_system": "nbro_landslide",
        "url": f"{BASE_URL}/index.php?option=com_dmcreports&view=reports&report_type_id=5&Itemid=276&limit=5&lang=en",
    },
]

HEADERS = {
    "User-Agent": "SL-Disaster-OpenAPI-Prototype/1.0 (+https://github.com/open-civic-sl; polite-poller)",
    "Accept": "text/html,application/pdf,*/*;q=0.8",
}

REQUEST_DELAY_SEC = 4.0
TIMEOUT_SEC = 12.0
MAX_ATTEMPTS = 3
RETRY_BACKOFF_SEC = 2.0
MAX_NEW_PER_FEED = 5

NON_ENGLISH_MARKERS = (
    "(tamil",
    "tamil language",
    "(sinhala",
    "sinhala language",
    "_si.",
    "_ta.",
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class FeedItem:
    title: str
    published_at: datetime
    url: str


def short_error(exc: Exception) -> str:
    """Compact, user-facing failure reason stored in system_status."""
    return f"{type(exc).__name__}: {exc}"[:300]


def resolve_bulletin_type(source_system: str, title: str) -> str | None:
    """Route mixed feeds by bulletin type without inventing new source_system values."""
    lower = title.lower()
    if source_system == "dmc_sitrep" and "drought" in lower:
        return "drought_sitrep"
    if source_system == "meteo_advisory":
        if "thunderstorm" in lower or "lightning" in lower:
            return "thunderstorm_advisory"
        if "heavy rain" in lower and ("advisory" in lower or "warning" in lower):
            return "heavy_rain_advisory"
        if any(word in lower for word in ("marine", "fishing", "sea area")):
            return "marine_advisory"
        if "forecast" in lower or "weather report" in lower:
            return "general_forecast"
    return None


def fetch_url(url: str, *, sleep=time.sleep) -> httpx.Response:
    last_exc: Exception | None = None

    flag = os.environ.get("DMC_INSECURE_TLS", "").strip().lower()
    verify = flag not in {"1", "true", "yes", "on"}
    if not verify:
        logger.warning("DMC_INSECURE_TLS is set: SSL certificate verification is DISABLED")

    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            with httpx.Client(
                headers=HEADERS,
                timeout=TIMEOUT_SEC,
                follow_redirects=True,
                verify=verify,
            ) as client:
                resp = client.get(url)
                resp.raise_for_status()
                return resp
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code
            if status != 429 and not (500 <= status < 600):
                raise
            last_exc = exc
        except httpx.RequestError as exc:
            last_exc = exc

        if attempt < MAX_ATTEMPTS:
            delay = RETRY_BACKOFF_SEC * (2 ** (attempt - 1))
            logger.warning(
                "Request failed (%s); retry %d/%d in %.1fs",
                last_exc,
                attempt,
                MAX_ATTEMPTS,
                delay,
            )
            sleep(delay)

    raise last_exc  # type: ignore[misc]


# Kept as an alias for callers that used the old name.
fetch_with_ssl_fallback = fetch_url


def update_system_status(
    conn: sqlite3.Connection,
    source_system: str,
    ok: bool,
    reason: str | None = None,
):
    now = datetime.now(timezone.utc).isoformat()
    if ok:
        conn.execute(
            """
            INSERT INTO system_status (source_system, last_checked_at, last_success_at, status, last_error)
            VALUES (?, ?, ?, 'live', NULL)
            ON CONFLICT(source_system) DO UPDATE SET
                last_checked_at = excluded.last_checked_at,
                last_success_at = excluded.last_success_at,
                status = 'live',
                last_error = NULL
            """,
            (source_system, now, now),
        )
    else:
        conn.execute(
            """
            INSERT INTO system_status (source_system, last_checked_at, status, last_error)
            VALUES (?, ?, 'degraded', ?)
            ON CONFLICT(source_system) DO UPDATE SET
                last_checked_at = excluded.last_checked_at,
                status = 'degraded',
                last_error = excluded.last_error
            """,
            (source_system, now, reason or "Unknown failure"),
        )
    conn.commit()


def _find_report_table(soup: BeautifulSoup):
    table = soup.select_one("table.mtable")
    if table is not None:
        return table

    for candidate in soup.find_all("table"):
        header = candidate.find("tr", class_="mhead") or candidate.find("tr")
        if header is None:
            continue
        labels = [
            cell.get_text(" ", strip=True).lower()
            for cell in header.find_all(["td", "th"])
        ]
        if any(label == "title" for label in labels) and any(
            "date" in label for label in labels
        ):
            return candidate
    return None


def _is_non_english(title: str, href: str) -> bool:
    haystack = f"{title} {href}".lower()
    return any(marker in haystack for marker in NON_ENGLISH_MARKERS)


def _is_valid_download_link(link) -> bool:
    href = link.get("href", "").strip().lower()
    anchor_text = link.get_text(" ", strip=True).lower()
    return (
        ".pdf" in href
        or "task=download" in href
        or anchor_text in {"download", "pdf"}
    )


def _parse_published_at(date_text: str, time_text: str) -> datetime | None:
    value = f"{date_text.strip()} {(time_text or '00:00').strip()}".strip()
    for fmt in ("%Y-%m-%d %H:%M", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            return datetime.strptime(value, fmt)
        except ValueError:
            continue
    return None


def extract_pdf_links(html: str) -> list[FeedItem]:
    soup = BeautifulSoup(html, "html.parser")
    table = _find_report_table(soup)
    if table is None:
        return []

    items: list[FeedItem] = []
    for row in table.find_all("tr"):
        cols = row.find_all("td", recursive=False)
        if len(cols) < 3:
            continue

        link = row.find("a", href=True)
        if link is None or not _is_valid_download_link(link):
            continue

        href = link["href"].strip()
        title = cols[0].get_text(" ", strip=True)
        if not title or _is_non_english(title, href):
            continue

        published_at = _parse_published_at(
            cols[1].get_text(" ", strip=True),
            cols[2].get_text(" ", strip=True) if len(cols) > 2 else "",
        )
        if published_at is None:
            logger.debug("Skipping '%s': unparseable date/time", title)
            continue

        items.append(FeedItem(title, published_at, urljoin(BASE_URL, href)))

    items.sort(key=lambda item: item.published_at, reverse=True)
    return items


def extract_latest_pdf_link(html: str) -> tuple[str, str] | None:
    items = extract_pdf_links(html)
    if not items:
        return None
    return items[0].title, items[0].url


def poll_once(
    *,
    db_path: str | Path | None = None,
    fetcher=None,
    ingester=None,
    sleep=time.sleep,
    max_new_per_feed: int = MAX_NEW_PER_FEED,
):
    fetcher = fetcher or fetch_url
    ingester = ingester or extractor.ingest_pdf

    target_db = db_path or extractor.DB_PATH
    conn = sqlite3.connect(target_db, timeout=10.0)
    conn.execute("PRAGMA journal_mode=WAL;")
    ensure_schema(conn)
    try:
        for idx, feed in enumerate(DMC_FEEDS):
            if idx > 0:
                sleep(REQUEST_DELAY_SEC)

            source_system = feed["source_system"]
            logger.info("[%s] Checking latest bulletin list...", source_system)
            ok = True
            reason: str | None = None

            try:
                page_resp = fetcher(feed["url"])
                items = extract_pdf_links(page_resp.text)
                if not items:
                    reason = "No eligible English PDF found in feed"
                    logger.warning("[%s] %s; marking degraded", source_system, reason)
                    update_system_status(conn, source_system, ok=False, reason=reason)
                    continue

                unseen = []
                for item in items:
                    seen = conn.execute(
                        "SELECT 1 FROM documents WHERE source_url = ?", (item.url,)
                    ).fetchone()
                    if seen is None:
                        unseen.append(item)

                if not unseen:
                    logger.info(
                        "[%s] Up to date ('%s' already ingested).",
                        source_system,
                        items[0].title,
                    )
                    update_system_status(conn, source_system, ok=True)
                    continue

                if max_new_per_feed and max_new_per_feed > 0:
                    unseen = unseen[:max_new_per_feed]

                # Oldest first so the newest document stays active under the
                # supersede-all-for-source rule in extractor.ingest_pdf().
                batch = list(reversed(unseen))
                logger.info("[%s] %d new report(s) to ingest", source_system, len(batch))

                for item in batch:
                    sleep(REQUEST_DELAY_SEC)
                    logger.info(
                        "[%s] Downloading: %s (%s)",
                        source_system,
                        item.title,
                        item.published_at.isoformat(),
                    )
                    try:
                        pdf_resp = fetcher(item.url)
                        if not pdf_resp.content.lstrip().startswith(b"%PDF"):
                            raise ValueError("Downloaded payload is not a valid PDF")
                        with tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as tmp:
                            tmp.write(pdf_resp.content)
                            tmp_path = Path(tmp.name)
                        try:
                            kwargs = {
                                "source_system": source_system,
                                "source_url": item.url,
                            }
                            ingester_params = inspect.signature(ingester).parameters
                            if "db_path" in ingester_params:
                                kwargs["db_path"] = target_db
                            bulletin_type = resolve_bulletin_type(source_system, item.title)
                            if bulletin_type and "bulletin_type" in ingester_params:
                                kwargs["bulletin_type"] = bulletin_type
                            result = ingester(tmp_path, **kwargs)
                            logger.info("[%s] Result: %s", source_system, result)
                        finally:
                            tmp_path.unlink(missing_ok=True)
                    except Exception as exc:
                        reason = short_error(exc)
                        logger.exception(
                            "[%s] Failed to ingest '%s': %s", source_system, item.title, reason
                        )
                        ok = False

                update_system_status(conn, source_system, ok=ok, reason=reason)

            except Exception as exc:
                reason = short_error(exc)
                logger.exception(
                    "[%s] Poll failed (serving cached DB data): %s", source_system, reason
                )
                update_system_status(conn, source_system, ok=False, reason=reason)
    finally:
        conn.close()


def check_feeds(*, db_path: str | Path | None = None, fetcher=None, sleep=time.sleep) -> dict:
    """Dry run: list found/new PDFs without writing to the DB or calling an LLM."""
    fetcher = fetcher or fetch_url
    target_db = Path(db_path or extractor.DB_PATH)
    if target_db.exists():
        conn = sqlite3.connect(f"file:{target_db}?mode=ro", uri=True)
    else:
        conn = sqlite3.connect(":memory:")

    summary: dict[str, dict] = {}
    try:
        for idx, feed in enumerate(DMC_FEEDS):
            if idx > 0:
                sleep(REQUEST_DELAY_SEC)
            source_system = feed["source_system"]
            info: dict = {"found": 0, "new": [], "error": None}
            try:
                page_resp = fetcher(feed["url"])
                items = extract_pdf_links(page_resp.text)
                info["found"] = len(items)
                for item in items:
                    try:
                        seen = conn.execute(
                            "SELECT 1 FROM documents WHERE source_url = ?", (item.url,)
                        ).fetchone()
                    except sqlite3.OperationalError:
                        seen = None
                    if seen is None:
                        info["new"].append(
                            {
                                "title": item.title,
                                "published_at": item.published_at.isoformat(),
                                "url": item.url,
                                "bulletin_type": resolve_bulletin_type(source_system, item.title),
                            }
                        )
            except Exception as exc:
                info["error"] = short_error(exc)

            summary[source_system] = info
            if info["error"]:
                print(f"[{source_system}] ERROR {info['error']}")
            else:
                print(f"[{source_system}] {info['found']} PDF(s) found, {len(info['new'])} new")
                for entry in info["new"]:
                    print(
                        f"  NEW {entry['published_at']} {entry['title']} "
                        f"({entry['bulletin_type'] or 'auto'}) {entry['url']}"
                    )
    finally:
        conn.close()
    return summary


def run_scheduler(interval_minutes: int = 20):
    logger.info("Starting gentle DMC poller (interval: %d min)...", interval_minutes)
    next_at = time.monotonic()
    while True:
        try:
            poll_once()
        except Exception:
            logger.exception("Unexpected scheduler error")
        next_at += interval_minutes * 60
        delay = max(0.0, next_at - time.monotonic())
        logger.info("Sleeping %.1f min until next check...", delay / 60)
        time.sleep(delay)


if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    if "--check" in sys.argv:
        check_feeds()
    elif "--loop" in sys.argv:
        run_scheduler(interval_minutes=20)
    else:
        poll_once()
