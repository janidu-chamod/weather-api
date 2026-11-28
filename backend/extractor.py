import hashlib
import json
import logging
import os
import re
import shutil
import sqlite3
from pathlib import Path
from typing import Literal, Optional

import httpx
import pymupdf
from google import genai
from google.genai import types
from pydantic import BaseModel, Field
from rapidfuzz import fuzz, process

from places_utils import (
    DS_CAPITAL_ALIASES,
    PLACE_ALIASES,
    infer_bulletin_type,
    normalize_name,
    to_utc_timestamp,
)
from seed_places import ensure_schema

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "disaster.db"
CACHE_DIR = BASE_DIR / "cache"

logger = logging.getLogger(__name__)


# ==============================================================================
# LLM Configuration
# You can paste your API keys directly below, or override via environment vars:
#   LLM_PROVIDER ("auto" | "openrouter" | "gemini")
#   OPENROUTER_API_KEY, OPENROUTER_MODEL
#   GEMINI_API_KEY, GEMINI_MODEL
# Note: Do not commit real API keys to git if pasting them here.
# ==============================================================================
LLM_PROVIDER: str = "openrouter"

OPENROUTER_API_KEY: str = ""
OPENROUTER_MODEL: str = "openrouter/free"
OPENROUTER_API_URL: str = "https://openrouter.ai/api/v1/chat/completions"

GEMINI_API_KEY: str = ""
DEFAULT_GEMINI_MODEL = "gemini-3.8-flash"


def get_openrouter_api_key() -> str:
    return os.environ.get("OPENROUTER_API_KEY", "").strip() or OPENROUTER_API_KEY.strip()


def get_openrouter_model() -> str:
    return os.environ.get("OPENROUTER_MODEL", "").strip() or OPENROUTER_MODEL.strip() or "openrouter/free"


def get_gemini_api_key() -> str:
    return os.environ.get("GEMINI_API_KEY", "").strip() or GEMINI_API_KEY.strip()


def get_gemini_model() -> str:
    return os.environ.get("GEMINI_MODEL", "").strip() or DEFAULT_GEMINI_MODEL


def get_llm_provider() -> str:
    configured = (os.environ.get("LLM_PROVIDER", "").strip() or LLM_PROVIDER).lower()
    if configured in ("openrouter", "gemini"):
        return configured
    if get_openrouter_api_key():
        return "openrouter"
    if get_gemini_api_key():
        return "gemini"
    raise RuntimeError(
        "No LLM API key configured. Paste OPENROUTER_API_KEY or GEMINI_API_KEY in extractor.py "
        "or set them as environment variables."
    )


def get_genai_client() -> genai.Client:
    api_key = get_gemini_api_key()
    if not api_key:
        raise RuntimeError(
            "GEMINI_API_KEY is not set. Paste it in extractor.py or set the GEMINI_API_KEY env var."
        )
    return genai.Client(api_key=api_key)


class ExtractedAlertItem(BaseModel):
    location_name: str = Field(
        description="Name of the Province, District, or DS Division. Expand grouped lists into individual entries."
    )
    parent_district: Optional[str] = Field(
        None,
        description="If admin_level is 'ds_division', specify its parent District name to disambiguate duplicate names.",
    )
    admin_level: Literal["province", "district", "ds_division"] = Field(
        description="Use 'district' if the table says 'All DSs' or lists a whole district."
    )
    hazard: Literal[
        "flood", "landslide", "heavy_rain", "strong_wind", "lightning", "heat", "general_disaster"
    ]
    severity: Literal["high", "low"] = Field(
        description=(
            "'high' for Red/Amber advisories, Landslide Level 2 or 3, Major/Minor Floods, "
            "or Situation Report districts with deaths, active safety centers, or >100 affected families. "
            "'low' for Yellow/Level 1/Alert level or minor routine mentions."
        )
    )
    native_level: str = Field(
        description="Original warning label or key metric from the PDF, e.g., 'Level 3 (Red)', '142 families affected'."
    )
    reason: str = Field(
        description="Concise 1-sentence reason for the warning or impact summary."
    )
    source_snippet: str = Field(
        description="Exact verbatim line or table row copied from the PDF text supporting this alert."
    )
    affected_families: Optional[int] = None
    affected_persons: Optional[int] = None
    deaths: Optional[int] = None
    injured: Optional[int] = None
    missing: Optional[int] = None
    houses_fully_damaged: Optional[int] = None
    houses_partially_damaged: Optional[int] = None
    safety_centers: Optional[int] = None
    rainfall_mm: Optional[float] = None
    water_level_m: Optional[float] = None


class ExtractedReport(BaseModel):
    issued_at: str = Field(description="ISO-8601 timestamp or YYYY-MM-DD HH:MM from report header.")
    expires_at: Optional[str] = Field(
        None, description="ISO-8601 expiration timestamp if 'Valid Until' is stated, else null."
    )
    bulletin_type: Optional[str] = Field(
        None,
        description=(
            "One of: sitrep, landslide_ew, general_forecast, heavy_rain_advisory, "
            "thunderstorm_advisory, marine_advisory, advisory."
        ),
    )
    headline_summary: str = Field(description="One-sentence English summary of the overall bulletin.")
    headline_summary_si: Optional[str] = Field(
        None, description="One-sentence Sinhala summary if Sinhala Unicode text is present in the PDF, else null."
    )
    headline_summary_ta: Optional[str] = Field(
        None, description="One-sentence Tamil summary if Tamil Unicode text is present in the PDF, else null."
    )
    alerts: list[ExtractedAlertItem]


SYSTEM_INSTRUCTION = """
You are a disaster data normalizer for Sri Lanka (DMC, NBRO, Dept of Meteorology).
Extract structured warnings and affected locations from the provided PDF text and [STRUCTURED TABLES] blocks.

Rules:
1. Ignore garbled non-Unicode Sinhala/Tamil font blocks; read English text, [STRUCTURED TABLES], and clean Unicode Sinhala/Tamil sections (for headline_summary_si / headline_summary_ta).
2. Ignore 'Total' / 'District Total' / 'Province Total' summary rows at the bottom of Situation Report tables.
3. Expand grouped regions into individual entries (e.g., 'Western and Sabaragamuwa provinces' -> two separate province items).
4. If a landslide or disaster table specifies 'All DSs' under a District, output one item with admin_level='district'.
5. Pay strict attention to [STRUCTURED TABLES] column boundaries! Empty cells are preserved as blank between '|' delimiters:
   - Never confuse 'Injured People' with 'Deaths'.
   - Never confuse 'Houses Partially Damaged' or 'Houses Fully Damaged' with 'No. of Safety Locations' (safety_centers).
   - Populate numeric fields ONLY when explicitly stated; otherwise leave null.
6. Copy an exact verbatim line or table row from the PDF text or [STRUCTURED TABLES] into source_snippet for every alert. Never invent locations or numbers.
"""


def _format_tables_markdown(page: pymupdf.Page) -> str:
    try:
        finder = page.find_tables()
    except Exception:
        return ""
    blocks: list[str] = []
    for table in getattr(finder, "tables", []):
        rows = table.extract()
        if not rows:
            continue
        lines = []
        for row in rows:
            cells = [re.sub(r"\s+", " ", (cell or "")).strip() for cell in row]
            if any(cells):
                lines.append(" | ".join(cells))
        if lines:
            blocks.append("\n".join(lines))
    return "\n\n".join(blocks)


def extract_pdf_text(pdf_path: Path) -> str:
    doc = pymupdf.open(pdf_path)
    pages: list[str] = []
    for page in doc:
        plain = page.get_text("text").strip()
        tables = _format_tables_markdown(page)
        if tables:
            pages.append(f"{plain}\n\n[STRUCTURED TABLES]\n{tables}")
        else:
            pages.append(plain)
    doc.close()
    return "\n--- PAGE BREAK ---\n".join(pages).strip()


def verify_snippet(snippet: str, raw_pdf_text: str) -> str:
    clean_snip = re.sub(r"\s+", " ", snippet).strip().lower()
    clean_pdf = re.sub(r"\s+", " ", raw_pdf_text).strip().lower()
    if len(clean_snip) >= 6 and clean_snip in clean_pdf:
        return "verified"

    # Handle structured pipe/comma table summaries such as "Badulla | Haldummulla, Welimada"
    if "|" in clean_snip or "," in clean_snip:
        tokens = [
            re.sub(r"[^a-z0-9\s.-]", "", part).strip()
            for part in re.split(r"[|,;]+", clean_snip)
        ]
        ignored = {"", "all dss", "all ds", "ds division", "ds divisions"}
        substantive = [t for t in tokens if t not in ignored and len(t) >= 3]
        if substantive and all(t in clean_pdf for t in substantive) and any(len(t) >= 4 for t in substantive):
            return "verified"

    return "unverified_snippet"


def validate_metric_bounds(item: ExtractedAlertItem) -> Optional[str]:
    int_bounds = {
        "affected_families": (0, 500_000),
        "affected_persons": (0, 2_000_000),
        "deaths": (0, 50_000),
        "injured": (0, 100_000),
        "missing": (0, 50_000),
        "houses_fully_damaged": (0, 500_000),
        "houses_partially_damaged": (0, 500_000),
        "safety_centers": (0, 5_000),
    }
    for field, (low, high) in int_bounds.items():
        val = getattr(item, field)
        if val is not None and not (low <= val <= high):
            return f"Metric {field}={val} outside bounds [{low}, {high}]"

    if item.rainfall_mm is not None and not (0.0 <= item.rainfall_mm <= 2_000.0):
        return f"Metric rainfall_mm={item.rainfall_mm} outside bounds [0, 2000]"

    if item.water_level_m is not None and not (-5.0 <= item.water_level_m <= 100.0):
        return f"Metric water_level_m={item.water_level_m} outside bounds [-5, 100]"

    return None


class PlaceResolver:
    def __init__(self, conn: sqlite3.Connection):
        rows = conn.execute(
            """
            SELECT p_code, admin_level, name_en, normalized_name,
                   province_pcode, province_name, district_pcode, district_name
            FROM places
            """
        ).fetchall()

        self.places = [
            {
                "p_code": r[0],
                "admin_level": r[1],
                "name_en": r[2],
                "normalized_name": r[3],
                "province_pcode": r[4],
                "province_name": r[5],
                "district_pcode": r[6],
                "district_name": r[7],
            }
            for r in rows
        ]

    def resolve_many(
        self, raw_name: str, admin_level: str, parent_district: Optional[str] = None
    ) -> list[dict]:
        norm_target = normalize_name(raw_name)
        if not norm_target:
            return []

        candidates = [p for p in self.places if p["admin_level"] == admin_level]

        if admin_level == "ds_division" and parent_district:
            norm_parent = normalize_name(parent_district)
            scoped = [
                p for p in candidates
                if p["district_name"] and normalize_name(p["district_name"]) == norm_parent
            ]
            if scoped:
                candidates = scoped

        for p in candidates:
            if p["normalized_name"] == norm_target:
                return [p]

        alias_targets = PLACE_ALIASES.get(norm_target)
        if not alias_targets and admin_level == "ds_division":
            alias_targets = DS_CAPITAL_ALIASES.get(norm_target)
        if alias_targets:
            matched = [p for p in candidates if p["normalized_name"] in alias_targets]
            if matched:
                return matched

        choices = {i: p["normalized_name"] for i, p in enumerate(candidates)}
        match = process.extractOne(norm_target, choices, scorer=fuzz.WRatio, score_cutoff=85)
        if match:
            _, _, idx = match
            return [candidates[idx]]

        return []

    def resolve(
        self, raw_name: str, admin_level: str, parent_district: Optional[str] = None
    ) -> Optional[dict]:
        matches = self.resolve_many(raw_name, admin_level, parent_district)
        return matches[0] if matches else None


def _place_pcode(row_or_place: dict) -> str:
    return (
        row_or_place.get("ds_pcode")
        or row_or_place.get("district_pcode")
        or row_or_place.get("province_pcode")
        or row_or_place["p_code"]
    )


def _snapshot_active_alerts(
    conn: sqlite3.Connection, source_system: str, bulletin_type: str
) -> dict[tuple[str, str], dict]:
    rows = conn.execute(
        """
        SELECT a.admin_level, a.province_pcode, a.province_name,
               a.district_pcode, a.district_name, a.ds_pcode, a.ds_name,
               a.hazard, a.severity
        FROM alerts a
        JOIN documents d ON a.document_id = d.id
        WHERE d.source_system = ? AND d.bulletin_type = ? AND d.is_superseded = 0
        """,
        (source_system, bulletin_type),
    ).fetchall()
    snapshot: dict[tuple[str, str], dict] = {}
    for r in rows:
        admin_level = r[0]
        p_code = r[5] or r[3] or r[1]
        place_name = r[6] if admin_level == "ds_division" else (r[4] if admin_level == "district" else r[2])
        hazard = r[7]
        severity = r[8]
        key = (p_code, hazard)
        existing = snapshot.get(key)
        if existing is None or severity == "high":
            snapshot[key] = {
                "admin_level": admin_level,
                "p_code": p_code,
                "place_name": place_name,
                "hazard": hazard,
                "severity": severity,
            }
    return snapshot


def _record_alert_events(
    conn: sqlite3.Connection,
    doc_id: int,
    source_system: str,
    bulletin_type: str,
    previous: dict[tuple[str, str], dict],
    current: dict[tuple[str, str], dict],
) -> list[dict]:
    events: list[dict] = []
    for key, cur in current.items():
        prev = previous.get(key)
        if prev is None:
            event_type = "new"
            prev_sev = None
        elif prev["severity"] == "low" and cur["severity"] == "high":
            event_type = "escalated"
            prev_sev = "low"
        elif prev["severity"] == "high" and cur["severity"] == "low":
            event_type = "deescalated"
            prev_sev = "high"
        else:
            continue
        events.append(
            {
                "document_id": doc_id,
                "source_system": source_system,
                "bulletin_type": bulletin_type,
                "event_type": event_type,
                "admin_level": cur["admin_level"],
                "p_code": cur["p_code"],
                "place_name": cur["place_name"],
                "hazard": cur["hazard"],
                "previous_severity": prev_sev,
                "new_severity": cur["severity"],
            }
        )

    for key, prev in previous.items():
        if key not in current:
            events.append(
                {
                    "document_id": doc_id,
                    "source_system": source_system,
                    "bulletin_type": bulletin_type,
                    "event_type": "cleared",
                    "admin_level": prev["admin_level"],
                    "p_code": prev["p_code"],
                    "place_name": prev["place_name"],
                    "hazard": prev["hazard"],
                    "previous_severity": prev["severity"],
                    "new_severity": None,
                }
            )

    if events:
        conn.executemany(
            """
            INSERT INTO alert_events (
                document_id, source_system, bulletin_type, event_type,
                admin_level, p_code, place_name, hazard, previous_severity, new_severity
            ) VALUES (
                :document_id, :source_system, :bulletin_type, :event_type,
                :admin_level, :p_code, :place_name, :hazard, :previous_severity, :new_severity
            )
            """,
            events,
        )
    return events


def _dispatch_webhook(events: list[dict]) -> None:
    webhook_url = os.environ.get("ALERT_WEBHOOK_URL", "").strip()
    if not webhook_url:
        return
    important = [
        e for e in events
        if e["event_type"] in ("new", "escalated") and e["new_severity"] == "high"
    ]
    if not important:
        return
    try:
        httpx.post(webhook_url, json={"events": important}, timeout=5.0)
    except Exception:
        logger.warning("Failed to dispatch alert webhook to %s", webhook_url)


def _persist_cache(
    cache_dir: Optional[Path],
    pdf_path: Path,
    content_hash: str,
    report: ExtractedReport,
) -> None:
    if cache_dir is None:
        return
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
        cached_pdf = cache_dir / f"{content_hash}.pdf"
        if not cached_pdf.exists():
            shutil.copy2(pdf_path, cached_pdf)
        cached_json = cache_dir / f"{content_hash}.json"
        cached_json.write_text(report.model_dump_json(indent=2), encoding="utf-8")
    except Exception:
        logger.warning("Failed to persist ingestion cache for %s", content_hash)


def _strip_json_fences(text: str) -> str:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end != -1 and end > start:
        cleaned = cleaned[start : end + 1]
    return cleaned.strip()


def extract_with_openrouter(raw_text: str, source_system: str) -> ExtractedReport:
    api_key = get_openrouter_api_key()
    if not api_key:
        raise RuntimeError(
            "OPENROUTER_API_KEY is not set. Paste it in extractor.py or set the OPENROUTER_API_KEY env var."
        )

    schema_json = json.dumps(ExtractedReport.model_json_schema(), ensure_ascii=False)
    system_prompt = (
        f"{SYSTEM_INSTRUCTION.strip()}\n\n"
        "Return ONLY a single valid JSON object (no markdown fences, no commentary) conforming strictly "
        f"to this JSON Schema:\n{schema_json}"
    )
    user_prompt = f"Extract disaster alert data from this {source_system} document:\n\n{raw_text}"
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "HTTP-Referer": "https://github.com/open-civic-sl/weather-api",
        "X-Title": "Sri Lanka Disaster & Weather Alerts API",
    }
    base_payload = {
        "model": get_openrouter_model(),
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        "temperature": 0.0,
    }

    payload_with_fmt = {**base_payload, "response_format": {"type": "json_object"}}
    resp = httpx.post(OPENROUTER_API_URL, headers=headers, json=payload_with_fmt, timeout=60.0)
    if resp.status_code == 400 and "response_format" in resp.text.lower():
        resp = httpx.post(OPENROUTER_API_URL, headers=headers, json=base_payload, timeout=60.0)
    if resp.status_code >= 400:
        logger.error("OpenRouter API error (%s): %s", resp.status_code, resp.text)
    resp.raise_for_status()

    data = resp.json()
    content = data["choices"][0]["message"]["content"]
    if isinstance(content, list):
        content = "".join(part.get("text", "") for part in content if isinstance(part, dict))
    return ExtractedReport.model_validate_json(_strip_json_fences(content))


def extract_with_gemini(raw_text: str, source_system: str) -> ExtractedReport:
    client = get_genai_client()
    response = client.models.generate_content(
        model=get_gemini_model(),
        contents=f"Extract disaster alert data from this {source_system} document:\n\n{raw_text}",
        config=types.GenerateContentConfig(
            system_instruction=SYSTEM_INSTRUCTION,
            response_mime_type="application/json",
            response_schema=ExtractedReport,
            temperature=0.0,
        ),
    )
    return ExtractedReport.model_validate_json(response.text)


def extract_report(raw_text: str, source_system: str) -> ExtractedReport:
    configured = (os.environ.get("LLM_PROVIDER", "").strip() or LLM_PROVIDER).lower()
    provider = get_llm_provider()
    if provider == "openrouter":
        try:
            return extract_with_openrouter(raw_text, source_system)
        except Exception:
            if configured == "auto" and get_gemini_api_key():
                logger.warning("OpenRouter extraction failed; falling back to Gemini", exc_info=True)
                return extract_with_gemini(raw_text, source_system)
            raise
    return extract_with_gemini(raw_text, source_system)


_UNSET = object()


def ingest_pdf(
    pdf_path: str | Path,
    source_system: Literal["dmc_sitrep", "nbro_landslide", "meteo_advisory"],
    source_url: Optional[str] = None,
    report: Optional[ExtractedReport] = None,
    *,
    db_path: Optional[str | Path] = None,
    cache_dir: Optional[Path] | object = _UNSET,
) -> dict:
    pdf_path = Path(pdf_path)
    raw_text = extract_pdf_text(pdf_path)
    if len(raw_text) < 50:
        raise ValueError("Extracted PDF text is empty or unreadable.")

    content_hash = hashlib.sha256(raw_text.encode("utf-8")).hexdigest()
    conn = sqlite3.connect(db_path or DB_PATH, timeout=10.0)
    conn.execute("PRAGMA journal_mode=WAL;")
    ensure_schema(conn)

    existing = conn.execute(
        "SELECT id FROM documents WHERE content_hash = ?", (content_hash,)
    ).fetchone()
    if existing:
        conn.close()
        return {"status": "skipped_duplicate", "document_id": existing[0]}

    if report is None:
        report = extract_report(raw_text, source_system)

    bulletin_type = report.bulletin_type or infer_bulletin_type(
        source_system, source_url, report.headline_summary, raw_text
    )
    issued_utc = to_utc_timestamp(report.issued_at) or report.issued_at
    expires_utc = to_utc_timestamp(report.expires_at)

    resolver = PlaceResolver(conn)
    previous_alerts = _snapshot_active_alerts(conn, source_system, bulletin_type)

    conn.execute(
        """
        UPDATE documents
        SET is_superseded = 1
        WHERE source_system = ? AND bulletin_type = ? AND is_superseded = 0
        """,
        (source_system, bulletin_type),
    )

    cur = conn.execute(
        """
        INSERT INTO documents (
            source_system, bulletin_type, source_url, content_hash,
            issued_at, expires_at, headline_summary, headline_summary_si, headline_summary_ta
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            source_system,
            bulletin_type,
            source_url or f"local://{pdf_path.name}",
            content_hash,
            issued_utc,
            expires_utc,
            report.headline_summary,
            report.headline_summary_si,
            report.headline_summary_ta,
        ),
    )
    doc_id = cur.lastrowid

    inserted_count = 0
    unverified_count = 0
    rejected = []
    current_alerts: dict[tuple[str, str], dict] = {}

    for item in report.alerts:
        bounds_err = validate_metric_bounds(item)
        if bounds_err:
            conn.execute(
                """
                INSERT INTO audit_rejected (document_id, raw_location_name, admin_level, rejection_reason, source_snippet)
                VALUES (?, ?, ?, ?, ?)
                """,
                (doc_id, item.location_name, item.admin_level, bounds_err, item.source_snippet),
            )
            rejected.append(f"{item.location_name}: {bounds_err}")
            continue

        matched_places = resolver.resolve_many(item.location_name, item.admin_level, item.parent_district)
        if not matched_places:
            conn.execute(
                """
                INSERT INTO audit_rejected (document_id, raw_location_name, admin_level, rejection_reason, source_snippet)
                VALUES (?, ?, ?, ?, ?)
                """,
                (doc_id, item.location_name, item.admin_level, "Unmatched place name", item.source_snippet),
            )
            rejected.append(f"{item.location_name} ({item.admin_level})")
            continue

        v_status = verify_snippet(item.source_snippet, raw_text)
        if v_status != "verified":
            unverified_count += 1

        for place in matched_places:
            ds_pcode = place["p_code"] if item.admin_level == "ds_division" else None
            ds_name = place["name_en"] if item.admin_level == "ds_division" else None

            conn.execute(
                """
                INSERT INTO alerts (
                    document_id, source_system, admin_level,
                    province_pcode, province_name, district_pcode, district_name,
                    ds_pcode, ds_name, hazard, severity, native_level,
                    affected_families, affected_persons, deaths, injured, missing,
                    houses_fully_damaged, houses_partially_damaged,
                    safety_centers, rainfall_mm, water_level_m,
                    reason, source_snippet, verification_status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    doc_id,
                    source_system,
                    item.admin_level,
                    place["province_pcode"],
                    place["province_name"],
                    place["district_pcode"],
                    place["district_name"],
                    ds_pcode,
                    ds_name,
                    item.hazard,
                    item.severity,
                    item.native_level,
                    item.affected_families,
                    item.affected_persons,
                    item.deaths,
                    item.injured,
                    item.missing,
                    item.houses_fully_damaged,
                    item.houses_partially_damaged,
                    item.safety_centers,
                    item.rainfall_mm,
                    item.water_level_m,
                    item.reason,
                    item.source_snippet,
                    v_status,
                ),
            )
            inserted_count += 1

            p_code = place["p_code"]
            key = (p_code, item.hazard)
            existing_cur = current_alerts.get(key)
            if existing_cur is None or item.severity == "high":
                current_alerts[key] = {
                    "admin_level": item.admin_level,
                    "p_code": p_code,
                    "place_name": place["name_en"],
                    "hazard": item.hazard,
                    "severity": item.severity,
                }

    events = _record_alert_events(
        conn, doc_id, source_system, bulletin_type, previous_alerts, current_alerts
    )

    conn.commit()
    conn.close()

    resolved_cache_dir = CACHE_DIR if cache_dir is _UNSET else cache_dir
    _persist_cache(resolved_cache_dir, pdf_path, content_hash, report)
    _dispatch_webhook(events)

    return {
        "status": "ingested",
        "document_id": doc_id,
        "bulletin_type": bulletin_type,
        "summary": report.headline_summary,
        "alerts_inserted": inserted_count,
        "unverified_snippets": unverified_count,
        "rejected": rejected,
        "events_recorded": len(events),
    }


if __name__ == "__main__":
    sample = BASE_DIR / "fixtures" / "sample_landslide.pdf"
    if sample.exists():
        print(ingest_pdf(sample, source_system="nbro_landslide"))
    else:
        print(f"Place a sample PDF at {sample} to test ingestion.")
