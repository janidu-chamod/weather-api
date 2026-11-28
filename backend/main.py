import hashlib
import json
import os
import shutil
import sqlite3
import xml.etree.ElementTree as ET
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, Optional

from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from rapidfuzz import fuzz, process
from shapely import Point, STRtree, from_geojson

try:
    from backend.places_utils import (
        DS_CAPITAL_ALIASES,
        HAZARD_LABELS,
        PLACE_ALIASES,
        SEVERITY_LABELS,
        normalize_name,
    )
    from backend.seed_places import ensure_schema
except ImportError:
    from places_utils import (
        DS_CAPITAL_ALIASES,
        HAZARD_LABELS,
        PLACE_ALIASES,
        SEVERITY_LABELS,
        normalize_name,
    )
    from seed_places import ensure_schema

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "disaster.db"
TMP_DB_PATH = Path("/tmp/disaster.db")
FRONTEND_DIR = BASE_DIR.parent / "frontend"

SEVERITY_RANK = {"high": 0, "low": 1}
LEVEL_RANK = {"ds_division": 0, "district": 1, "province": 2}
METRIC_FIELDS = (
    "affected_families",
    "affected_persons",
    "deaths",
    "injured",
    "missing",
    "houses_fully_damaged",
    "houses_partially_damaged",
    "safety_centers",
    "rainfall_mm",
    "water_level_m",
)


def resolve_runtime_db_path() -> Path:
    override = os.environ.get("DISASTER_DB_PATH", "").strip()
    if override:
        return Path(override)

    source_db = Path(DB_PATH)
    if os.environ.get("VERCEL") or not os.access(source_db.parent, os.W_OK):
        target = Path(TMP_DB_PATH)
        if source_db.exists() and (
            not target.exists()
            or source_db.stat().st_mtime > target.stat().st_mtime
        ):
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source_db, target)
            os.chmod(target, 0o644)
        return target
    return source_db


def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(resolve_runtime_db_path(), timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = 5000;")
    conn.execute("PRAGMA query_only = ON;")
    return conn


@asynccontextmanager
async def lifespan(app: FastAPI):
    conn = sqlite3.connect(resolve_runtime_db_path(), timeout=10.0)
    conn.row_factory = sqlite3.Row
    ensure_schema(conn)
    conn.commit()
    rows = conn.execute(
        """
        SELECT p_code, admin_level, name_en, normalized_name,
               province_pcode, province_name, district_pcode, district_name, geometry_json
        FROM places
        """
    ).fetchall()
    conn.close()

    all_places = [dict(r) for r in rows]
    ds_places = [p for p in all_places if p["admin_level"] == "ds_division"]
    ds_geometries = [from_geojson(p["geometry_json"]) for p in ds_places]

    app.state.all_places = all_places
    app.state.places_by_pcode = {p["p_code"]: p for p in all_places}
    app.state.ds_places = ds_places
    app.state.ds_geometries = ds_geometries
    app.state.ds_tree = STRtree(ds_geometries) if ds_geometries else None

    yield

    app.state.all_places.clear()
    app.state.places_by_pcode.clear()
    app.state.ds_places.clear()
    app.state.ds_geometries.clear()
    app.state.ds_tree = None


app = FastAPI(
    title="Sri Lanka Disaster & Weather Alerts API",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["GET"],
    allow_headers=["*"],
)

if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=FRONTEND_DIR), name="static")


@app.get("/", include_in_schema=False)
def dashboard_index():
    index_file = FRONTEND_DIR / "index.html"
    if not index_file.exists():
        return {"service": "Sri Lanka Disaster & Weather Alerts API", "docs": "/docs"}
    return FileResponse(index_file)


@app.get("/health")
def health() -> dict:
    conn = get_db()
    try:
        alert_count = conn.execute("SELECT COUNT(*) FROM alerts").fetchone()[0]
        active_alerts = conn.execute(
            """
            SELECT COUNT(*)
            FROM alerts a
            JOIN documents d ON a.document_id = d.id
            WHERE d.is_superseded = 0
              AND (d.expires_at IS NULL OR d.expires_at > CURRENT_TIMESTAMP)
            """
        ).fetchone()[0]
        rejected_count = conn.execute("SELECT COUNT(*) FROM audit_rejected").fetchone()[0]
    finally:
        conn.close()
    return {
        "status": "ok",
        "alerts": alert_count,
        "active_alerts": active_alerts,
        "audit_rejected": rejected_count,
    }


def get_meta(conn: sqlite3.Connection) -> dict:
    rows = conn.execute(
        "SELECT source_system, last_checked_at, last_success_at, status, last_error "
        "FROM system_status"
    ).fetchall()
    if not rows:
        return {"data_status": "seeded_or_local", "sources": {}}

    sources = {
        r["source_system"]: {
            "last_checked_at": r["last_checked_at"],
            "last_success_at": r["last_success_at"],
            "status": r["status"],
            "last_error": _row_get(r, "last_error"),
        }
        for r in rows
    }
    overall = "degraded" if any(r["status"] == "degraded" for r in rows) else "live"
    return {"data_status": overall, "sources": sources}


def _row_get(row: sqlite3.Row, key: str, default=None):
    return row[key] if key in row.keys() else default


def _localized_summary(row: sqlite3.Row, lang: str) -> Optional[str]:
    if lang == "si":
        return _row_get(row, "headline_summary_si") or _row_get(row, "headline_summary")
    if lang == "ta":
        return _row_get(row, "headline_summary_ta") or _row_get(row, "headline_summary")
    return _row_get(row, "headline_summary")


def format_alerts(
    rows: list[sqlite3.Row], include_geo: bool = False, lang: str = "en"
) -> list[dict]:
    sorted_rows = sorted(
        rows,
        key=lambda r: (
            SEVERITY_RANK.get(r["severity"], 9),
            LEVEL_RANK.get(r["admin_level"], 9),
        ),
    )
    hazard_map = HAZARD_LABELS.get(lang, HAZARD_LABELS["en"])
    severity_map = SEVERITY_LABELS.get(lang, SEVERITY_LABELS["en"])

    results = []
    for r in sorted_rows:
        place_name = (
            r["ds_name"]
            if r["admin_level"] == "ds_division"
            else r["district_name"]
            if r["admin_level"] == "district"
            else r["province_name"]
        )
        metrics = {
            field: r[field]
            for field in METRIC_FIELDS
            if field in r.keys() and r[field] is not None
        }
        item = {
            "id": r["id"],
            "place": place_name,
            "admin_level": r["admin_level"],
            "ds_division": r["ds_name"],
            "district": r["district_name"],
            "province": r["province_name"],
            "hazard": r["hazard"],
            "hazard_label": hazard_map.get(r["hazard"], r["hazard"]),
            "severity": r["severity"],
            "severity_label": severity_map.get(r["severity"], r["severity"]),
            "native_level": r["native_level"],
            "reason": r["reason"],
            "metrics": metrics,
            "source_system": r["source_system"],
            "bulletin_type": _row_get(r, "bulletin_type", "general"),
            "headline_summary": _localized_summary(r, lang),
            "source_url": _row_get(r, "source_url"),
            "source_snippet": _row_get(r, "source_snippet"),
            "verification_status": r["verification_status"],
            "issued_at": r["issued_at"],
            "expires_at": r["expires_at"],
        }
        if include_geo and "geometry_json" in r.keys() and r["geometry_json"]:
            item["geometry"] = json.loads(r["geometry_json"])
        results.append(item)
    return results


def resolve_places_by_name(
    all_places: list[dict], name: str, allowed_levels: tuple[str, ...]
) -> list[dict]:
    norm_target = normalize_name(name)
    if not norm_target:
        return []

    candidates = [p for p in all_places if p["admin_level"] in allowed_levels]

    for level in allowed_levels:
        for p in candidates:
            if p["admin_level"] == level and p["normalized_name"] == norm_target:
                return [p]

    alias_targets = PLACE_ALIASES.get(norm_target)
    if not alias_targets and "ds_division" in allowed_levels and "district" not in allowed_levels:
        alias_targets = DS_CAPITAL_ALIASES.get(norm_target)
    if alias_targets:
        matched = [p for p in candidates if p["normalized_name"] in alias_targets]
        if matched:
            return matched

    choices = {i: p["normalized_name"] for i, p in enumerate(candidates)}
    match = process.extractOne(norm_target, choices, scorer=fuzz.WRatio, score_cutoff=80)
    if match:
        _, _, idx = match
        return [candidates[idx]]
    return []


def resolve_place_by_name(
    all_places: list[dict], name: str, allowed_levels: tuple[str, ...]
) -> Optional[dict]:
    matches = resolve_places_by_name(all_places, name, allowed_levels)
    return matches[0] if matches else None


def _active_clause(include_expired: bool = False) -> str:
    if include_expired:
        return "d.is_superseded = 0"
    return "d.is_superseded = 0 AND (d.expires_at IS NULL OR d.expires_at > CURRENT_TIMESTAMP)"


_DOC_SELECT = (
    "a.*, d.issued_at, d.expires_at, d.bulletin_type, "
    "d.headline_summary, d.headline_summary_si, d.headline_summary_ta, d.source_url"
)


@app.get("/v1/alerts/point")
def alerts_by_point(
    request: Request,
    lat: float = Query(..., description="Latitude in decimal degrees (e.g., 5.9549)"),
    lon: float = Query(..., description="Longitude in decimal degrees (e.g., 80.5550)"),
    lang: Literal["en", "si", "ta"] = Query("en", description="Response label language"),
):
    if not (5.8 <= lat <= 9.9 and 79.5 <= lon <= 82.0):
        raise HTTPException(
            status_code=400,
            detail="Coordinates fall outside Sri Lanka's bounding box (lat 5.8–9.9, lon 79.5–82.0).",
        )

    tree: Optional[STRtree] = request.app.state.ds_tree
    ds_places: list[dict] = request.app.state.ds_places
    ds_geometries: list = request.app.state.ds_geometries
    if not tree:
        raise HTTPException(status_code=503, detail="Spatial index not initialized. Run seed_places.py first.")

    pt = Point(lon, lat)
    indices = list(tree.query(pt, predicate="within"))

    if not indices:
        nearby = list(tree.query(pt, predicate="dwithin", distance=0.02))
        indices = sorted(nearby, key=lambda idx: pt.distance(ds_geometries[int(idx)]))

    if not indices:
        raise HTTPException(status_code=404, detail="Point is in open water outside Sri Lanka land boundaries.")

    matched_ds = ds_places[int(indices[0])]

    conn = get_db()
    rows = conn.execute(
        f"""
        SELECT {_DOC_SELECT}
        FROM alerts a
        JOIN documents d ON a.document_id = d.id
        WHERE {_active_clause()}
          AND (
              a.ds_pcode = ?
              OR (a.admin_level = 'district' AND a.district_pcode = ?)
              OR (a.admin_level = 'province' AND a.province_pcode = ?)
          )
        """,
        (
            matched_ds["p_code"],
            matched_ds["district_pcode"],
            matched_ds["province_pcode"],
        ),
    ).fetchall()
    meta = get_meta(conn)
    conn.close()

    alerts = format_alerts(rows, lang=lang)
    return {
        "query": {"type": "point", "lat": lat, "lon": lon},
        "resolved_location": {
            "ds_division": matched_ds["name_en"],
            "ds_pcode": matched_ds["p_code"],
            "district": matched_ds["district_name"],
            "district_pcode": matched_ds["district_pcode"],
            "province": matched_ds["province_name"],
            "province_pcode": matched_ds["province_pcode"],
        },
        "has_active_warning": len(alerts) > 0,
        "alert_count": len(alerts),
        "alerts": alerts,
        "meta": meta,
    }


@app.get("/v1/alerts/place")
def alerts_by_place(
    request: Request,
    name: str = Query(..., min_length=2, description="District or DS Division name (e.g., Matara, Kotapola)"),
    lang: Literal["en", "si", "ta"] = Query("en", description="Response label language"),
):
    places = resolve_places_by_name(
        request.app.state.all_places, name, allowed_levels=("district", "ds_division")
    )
    if not places:
        raise HTTPException(status_code=404, detail=f"Could not match '{name}' to a Sri Lankan District or DS Division.")

    conn = get_db()
    seen_ids: set[int] = set()
    all_rows: list[sqlite3.Row] = []

    for place in places:
        if place["admin_level"] == "district":
            rows = conn.execute(
                f"""
                SELECT {_DOC_SELECT}
                FROM alerts a
                JOIN documents d ON a.document_id = d.id
                WHERE {_active_clause()}
                  AND (
                      a.district_pcode = ?
                      OR (a.admin_level = 'province' AND a.province_pcode = ?)
                  )
                """,
                (place["p_code"], place["province_pcode"]),
            ).fetchall()
        else:
            rows = conn.execute(
                f"""
                SELECT {_DOC_SELECT}
                FROM alerts a
                JOIN documents d ON a.document_id = d.id
                WHERE {_active_clause()}
                  AND (
                      a.ds_pcode = ?
                      OR (a.admin_level = 'district' AND a.district_pcode = ?)
                      OR (a.admin_level = 'province' AND a.province_pcode = ?)
                  )
                """,
                (place["p_code"], place["district_pcode"], place["province_pcode"]),
            ).fetchall()

        for row in rows:
            if row["id"] not in seen_ids:
                seen_ids.add(row["id"])
                all_rows.append(row)

    meta = get_meta(conn)
    conn.close()

    alerts = format_alerts(all_rows, lang=lang)
    primary = places[0]
    payload: dict = {
        "query": {"type": "place", "name": name},
        "resolved_location": {
            "name": primary["name_en"],
            "admin_level": primary["admin_level"],
            "p_code": primary["p_code"],
            "district": primary["district_name"],
            "province": primary["province_name"],
        },
        "has_active_warning": len(alerts) > 0,
        "alert_count": len(alerts),
        "alerts": alerts,
        "meta": meta,
    }
    if len(places) > 1:
        payload["resolved_locations"] = [
            {
                "name": p["name_en"],
                "admin_level": p["admin_level"],
                "p_code": p["p_code"],
                "district": p["district_name"],
                "province": p["province_name"],
            }
            for p in places
        ]
    return payload


@app.get("/v1/alerts/all")
def all_high_warnings(
    include_geo: bool = Query(False, description="Include GeoJSON polygons for map rendering"),
    lang: Literal["en", "si", "ta"] = Query("en", description="Response label language"),
):
    conn = get_db()
    geo_select = ", p.geometry_json" if include_geo else ""
    geo_join = (
        "LEFT JOIN places p ON p.p_code = COALESCE(a.ds_pcode, a.district_pcode, a.province_pcode)"
        if include_geo
        else ""
    )

    rows = conn.execute(
        f"""
        SELECT {_DOC_SELECT}{geo_select}
        FROM alerts a
        JOIN documents d ON a.document_id = d.id
        {geo_join}
        WHERE {_active_clause()}
          AND a.severity = 'high'
        """
    ).fetchall()
    meta = get_meta(conn)
    conn.close()

    alerts = format_alerts(rows, include_geo=include_geo, lang=lang)
    return {
        "query": {"type": "all", "severity_filter": "high"},
        "alert_count": len(alerts),
        "alerts": alerts,
        "meta": meta,
    }


@app.get("/v1/alerts/province")
def alerts_by_province(
    request: Request,
    name: str = Query(..., min_length=2, description="Province name (e.g., Southern, Western, Central)"),
    include_geo: bool = Query(False, description="Include GeoJSON polygons for map rendering"),
    lang: Literal["en", "si", "ta"] = Query("en", description="Response label language"),
):
    province = resolve_place_by_name(
        request.app.state.all_places, name, allowed_levels=("province",)
    )
    if not province:
        raise HTTPException(status_code=404, detail=f"Could not match '{name}' to a Sri Lankan Province.")

    conn = get_db()
    geo_select = ", p.geometry_json" if include_geo else ""
    geo_join = (
        "LEFT JOIN places p ON p.p_code = COALESCE(a.ds_pcode, a.district_pcode, a.province_pcode)"
        if include_geo
        else ""
    )

    rows = conn.execute(
        f"""
        SELECT {_DOC_SELECT}{geo_select}
        FROM alerts a
        JOIN documents d ON a.document_id = d.id
        {geo_join}
        WHERE {_active_clause()}
          AND a.province_pcode = ?
        """,
        (province["p_code"],),
    ).fetchall()
    meta = get_meta(conn)
    conn.close()

    alerts = format_alerts(rows, include_geo=include_geo, lang=lang)
    return {
        "query": {"type": "province", "name": name},
        "resolved_province": {
            "name": province["name_en"],
            "p_code": province["p_code"],
        },
        "has_active_warning": len(alerts) > 0,
        "alert_count": len(alerts),
        "alerts": alerts,
        "meta": meta,
    }


def _query_filtered_alerts(
    conn: sqlite3.Connection,
    *,
    hazard: Optional[str] = None,
    severity: Optional[str] = None,
    source_system: Optional[str] = None,
    bulletin_type: Optional[str] = None,
    admin_level: Optional[str] = None,
    verification_status: Optional[str] = None,
    include_expired: bool = False,
    include_geo: bool = False,
) -> list[sqlite3.Row]:
    clauses = [_active_clause(include_expired=include_expired)]
    params: list = []

    filters = (
        ("a.hazard = ?", hazard),
        ("a.severity = ?", severity),
        ("a.source_system = ?", source_system),
        ("d.bulletin_type = ?", bulletin_type),
        ("a.admin_level = ?", admin_level),
        ("a.verification_status = ?", verification_status),
    )
    for sql_cond, val in filters:
        if val is not None:
            clauses.append(sql_cond)
            params.append(val)

    geo_select = ", p.geometry_json" if include_geo else ""
    geo_join = (
        "LEFT JOIN places p ON p.p_code = COALESCE(a.ds_pcode, a.district_pcode, a.province_pcode)"
        if include_geo
        else ""
    )
    where_sql = " AND ".join(clauses)
    return conn.execute(
        f"""
        SELECT {_DOC_SELECT}{geo_select}
        FROM alerts a
        JOIN documents d ON a.document_id = d.id
        {geo_join}
        WHERE {where_sql}
        """,
        params,
    ).fetchall()


@app.get("/v1/alerts")
def list_alerts(
    hazard: Optional[str] = Query(None, description="Filter by hazard (flood, landslide, heavy_rain, strong_wind, lightning, heat, general_disaster)"),
    severity: Optional[Literal["high", "low"]] = Query(None),
    source_system: Optional[Literal["dmc_sitrep", "nbro_landslide", "meteo_advisory"]] = Query(None),
    bulletin_type: Optional[str] = Query(None),
    admin_level: Optional[Literal["province", "district", "ds_division"]] = Query(None),
    verification_status: Optional[Literal["verified", "unverified_snippet"]] = Query(None),
    include_expired: bool = Query(False),
    include_geo: bool = Query(False),
    lang: Literal["en", "si", "ta"] = Query("en"),
):
    conn = get_db()
    rows = _query_filtered_alerts(
        conn,
        hazard=hazard,
        severity=severity,
        source_system=source_system,
        bulletin_type=bulletin_type,
        admin_level=admin_level,
        verification_status=verification_status,
        include_expired=include_expired,
        include_geo=include_geo,
    )
    meta = get_meta(conn)
    conn.close()

    alerts = format_alerts(rows, include_geo=include_geo, lang=lang)
    return {
        "query": {
            "type": "filtered",
            "hazard": hazard,
            "severity": severity,
            "source_system": source_system,
            "bulletin_type": bulletin_type,
            "admin_level": admin_level,
            "verification_status": verification_status,
            "include_expired": include_expired,
        },
        "alert_count": len(alerts),
        "alerts": alerts,
        "meta": meta,
    }


@app.get("/v1/alerts/geojson")
def alerts_geojson(
    hazard: Optional[str] = Query(None),
    severity: Optional[Literal["high", "low"]] = Query(None),
    source_system: Optional[Literal["dmc_sitrep", "nbro_landslide", "meteo_advisory"]] = Query(None),
    include_expired: bool = Query(False),
    lang: Literal["en", "si", "ta"] = Query("en"),
):
    conn = get_db()
    rows = _query_filtered_alerts(
        conn,
        hazard=hazard,
        severity=severity,
        source_system=source_system,
        include_expired=include_expired,
        include_geo=True,
    )
    meta = get_meta(conn)
    conn.close()

    alerts = format_alerts(rows, include_geo=True, lang=lang)
    features = []
    for item in alerts:
        geom = item.pop("geometry", None)
        if geom is None:
            continue
        features.append(
            {
                "type": "Feature",
                "id": item["id"],
                "geometry": geom,
                "properties": item,
            }
        )
    return {
        "type": "FeatureCollection",
        "features": features,
        "meta": meta,
    }


@app.get("/v1/alerts/cap")
def alerts_cap_xml(
    severity: Optional[Literal["high", "low"]] = Query(None),
):
    """Export active alerts as an OASIS Common Alerting Protocol (CAP) 1.2 XML feed."""
    conn = get_db()
    rows = _query_filtered_alerts(conn, severity=severity, include_expired=False, include_geo=False)
    conn.close()

    alerts = format_alerts(rows)
    ns = "urn:oasis:names:tc:emergency:cap:1.2"
    root = ET.Element("feed", xmlns=ns)
    ET.SubElement(root, "identifier").text = "lk-dmc-weather-api"
    ET.SubElement(root, "sender").text = "weather-api@dmc.lk.local"
    ET.SubElement(root, "sent").text = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    ET.SubElement(root, "status").text = "Actual"
    ET.SubElement(root, "msgType").text = "Alert"

    for item in alerts:
        alert_el = ET.SubElement(root, "alert", xmlns=ns)
        ET.SubElement(alert_el, "identifier").text = f"lk-alert-{item['id']}"
        ET.SubElement(alert_el, "sender").text = item["source_system"]
        ET.SubElement(alert_el, "sent").text = str(item["issued_at"])
        ET.SubElement(alert_el, "status").text = "Actual"
        ET.SubElement(alert_el, "msgType").text = "Alert"
        ET.SubElement(alert_el, "scope").text = "Public"

        info = ET.SubElement(alert_el, "info")
        ET.SubElement(info, "category").text = "Met" if item["source_system"] == "meteo_advisory" else "Geo"
        ET.SubElement(info, "event").text = item["hazard_label"]
        ET.SubElement(info, "urgency").text = "Immediate" if item["severity"] == "high" else "Expected"
        ET.SubElement(info, "severity").text = "Severe" if item["severity"] == "high" else "Moderate"
        ET.SubElement(info, "certainty").text = "Observed" if item["source_system"] == "dmc_sitrep" else "Likely"
        if item["expires_at"]:
            ET.SubElement(info, "expires").text = str(item["expires_at"])
        ET.SubElement(info, "headline").text = f"{item['place']}: {item['hazard_label']} ({item['native_level']})"
        ET.SubElement(info, "description").text = item["reason"]
        area = ET.SubElement(info, "area")
        ET.SubElement(area, "areaDesc").text = ", ".join(
            p for p in (item["ds_division"], item["district"], item["province"]) if p
        )

    xml_bytes = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    return Response(content=xml_bytes, media_type="application/xml")


@app.get("/v1/summary")
def alerts_summary():
    conn = get_db()
    active_where = _active_clause()

    docs = conn.execute(
        f"""
        SELECT d.id, d.source_system, d.bulletin_type, d.issued_at, d.expires_at,
               d.headline_summary, d.source_url
        FROM documents d
        WHERE {active_where}
        ORDER BY d.issued_at DESC
        """
    ).fetchall()

    totals_row = conn.execute(
        f"""
        SELECT
            COUNT(*) AS total_alerts,
            SUM(CASE WHEN a.severity = 'high' THEN 1 ELSE 0 END) AS high_severity_count,
            COALESCE(SUM(a.affected_families), 0) AS affected_families,
            COALESCE(SUM(a.affected_persons), 0) AS affected_persons,
            COALESCE(SUM(a.deaths), 0) AS deaths,
            COALESCE(SUM(a.injured), 0) AS injured,
            COALESCE(SUM(a.missing), 0) AS missing,
            COALESCE(SUM(a.houses_fully_damaged), 0) AS houses_fully_damaged,
            COALESCE(SUM(a.houses_partially_damaged), 0) AS houses_partially_damaged,
            COALESCE(SUM(a.safety_centers), 0) AS safety_centers
        FROM alerts a
        JOIN documents d ON a.document_id = d.id
        WHERE {active_where}
        """
    ).fetchone()

    by_hazard = conn.execute(
        f"""
        SELECT a.hazard, a.severity, COUNT(*) AS cnt
        FROM alerts a
        JOIN documents d ON a.document_id = d.id
        WHERE {active_where}
        GROUP BY a.hazard, a.severity
        """
    ).fetchall()

    by_source = conn.execute(
        f"""
        SELECT a.source_system, d.bulletin_type, COUNT(*) AS cnt
        FROM alerts a
        JOIN documents d ON a.document_id = d.id
        WHERE {active_where}
        GROUP BY a.source_system, d.bulletin_type
        """
    ).fetchall()

    by_district = conn.execute(
        f"""
        SELECT a.district_name AS district, a.province_name AS province,
               COUNT(*) AS alert_count,
               SUM(CASE WHEN a.severity = 'high' THEN 1 ELSE 0 END) AS high_count,
               COALESCE(SUM(a.affected_families), 0) AS affected_families,
               COALESCE(SUM(a.deaths), 0) AS deaths
        FROM alerts a
        JOIN documents d ON a.document_id = d.id
        WHERE {active_where} AND a.district_name IS NOT NULL
        GROUP BY a.district_name, a.province_name
        ORDER BY high_count DESC, affected_families DESC, alert_count DESC
        """
    ).fetchall()

    meta = get_meta(conn)
    conn.close()

    hazard_counts: dict[str, dict[str, int]] = {}
    for row in by_hazard:
        bucket = hazard_counts.setdefault(row["hazard"], {"high": 0, "low": 0, "total": 0})
        bucket[row["severity"]] = row["cnt"]
        bucket["total"] += row["cnt"]

    return {
        "total_alerts": totals_row["total_alerts"] or 0,
        "high_severity_count": totals_row["high_severity_count"] or 0,
        "totals": {
            "affected_families": totals_row["affected_families"],
            "affected_persons": totals_row["affected_persons"],
            "deaths": totals_row["deaths"],
            "injured": totals_row["injured"],
            "missing": totals_row["missing"],
            "houses_fully_damaged": totals_row["houses_fully_damaged"],
            "houses_partially_damaged": totals_row["houses_partially_damaged"],
            "safety_centers": totals_row["safety_centers"],
        },
        "by_hazard": hazard_counts,
        "by_source": [dict(r) for r in by_source],
        "by_district": [dict(r) for r in by_district],
        "active_documents": [dict(d) for d in docs],
        "meta": meta,
    }


@app.get("/v1/places/search")
def search_places(
    request: Request,
    q: str = Query(..., min_length=1, description="Search query for Province, District, or DS Division"),
    level: Optional[Literal["province", "district", "ds_division"]] = Query(None),
    limit: int = Query(10, ge=1, le=50),
):
    norm_q = normalize_name(q)
    all_places: list[dict] = request.app.state.all_places
    candidates = [
        p for p in all_places if level is None or p["admin_level"] == level
    ]

    if not norm_q:
        return {"query": q, "results": []}

    alias_targets = PLACE_ALIASES.get(norm_q, [])

    exact_or_prefix = []
    substring = []
    for p in candidates:
        pnorm = p["normalized_name"]
        if pnorm == norm_q or pnorm in alias_targets:
            exact_or_prefix.append((0, p))
        elif pnorm.startswith(norm_q):
            exact_or_prefix.append((1, p))
        elif norm_q in pnorm:
            substring.append((2, p))

    exact_or_prefix.sort(key=lambda pair: (pair[0], LEVEL_RANK.get(pair[1]["admin_level"], 9), pair[1]["name_en"]))
    substring.sort(key=lambda pair: (LEVEL_RANK.get(pair[1]["admin_level"], 9), pair[1]["name_en"]))
    combined = [p for _, p in exact_or_prefix + substring]

    if len(combined) < limit:
        seen_pcodes = {p["p_code"] for p in combined}
        choices = {i: p["normalized_name"] for i, p in enumerate(candidates) if p["p_code"] not in seen_pcodes}
        for _, score, idx in process.extract(norm_q, choices, scorer=fuzz.WRatio, limit=limit - len(combined)):
            if score >= 70:
                combined.append(candidates[idx])

    results = [
        {
            "p_code": p["p_code"],
            "name": p["name_en"],
            "admin_level": p["admin_level"],
            "district": p["district_name"],
            "province": p["province_name"],
        }
        for p in combined[:limit]
    ]
    return {"query": q, "results": results}


@app.get("/v1/places/{p_code}/geometry")
def place_geometry(request: Request, p_code: str):
    place = request.app.state.places_by_pcode.get(p_code)
    if not place:
        raise HTTPException(status_code=404, detail=f"Unknown place p_code '{p_code}'.")

    etag = f'"{hashlib.sha256(place["geometry_json"].encode("utf-8")).hexdigest()[:16]}"'
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": "public, max-age=86400"})

    feature = {
        "type": "Feature",
        "properties": {
            "p_code": place["p_code"],
            "name": place["name_en"],
            "admin_level": place["admin_level"],
            "district": place["district_name"],
            "province": place["province_name"],
        },
        "geometry": json.loads(place["geometry_json"]),
    }
    return Response(
        content=json.dumps(feature),
        media_type="application/geo+json",
        headers={"ETag": etag, "Cache-Control": "public, max-age=86400"},
    )


@app.get("/v1/status")
def system_diagnostics():
    conn = get_db()
    meta = get_meta(conn)
    active_docs = conn.execute(
        f"""
        SELECT id, source_system, bulletin_type, source_url, issued_at, expires_at, headline_summary
        FROM documents d
        WHERE {_active_clause()}
        ORDER BY issued_at DESC
        """
    ).fetchall()
    rejected_total = conn.execute("SELECT COUNT(*) FROM audit_rejected").fetchone()[0]
    rejected_recent = conn.execute(
        """
        SELECT r.id, r.document_id, d.source_system, r.raw_location_name,
               r.admin_level, r.rejection_reason, r.source_snippet
        FROM audit_rejected r
        JOIN documents d ON r.document_id = d.id
        ORDER BY r.id DESC
        LIMIT 20
        """
    ).fetchall()
    conn.close()

    return {
        "meta": meta,
        "active_documents": [dict(d) for d in active_docs],
        "audit_rejected_count": rejected_total,
        "audit_rejected_recent": [dict(r) for r in rejected_recent],
    }


@app.get("/v1/events")
def alert_events(limit: int = Query(50, ge=1, le=200)):
    conn = get_db()
    rows = conn.execute(
        """
        SELECT id, document_id, source_system, bulletin_type, event_type,
               admin_level, p_code, place_name, hazard, previous_severity,
               new_severity, created_at
        FROM alert_events
        ORDER BY id DESC
        LIMIT ?
        """,
        (limit,),
    ).fetchall()
    conn.close()
    return {"event_count": len(rows), "events": [dict(r) for r in rows]}
