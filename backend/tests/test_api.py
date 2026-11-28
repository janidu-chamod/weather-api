import json
import sqlite3
import xml.etree.ElementTree as ET

from fastapi.testclient import TestClient

import main
from tests.conftest import PLACE_COLUMNS


def test_docs_available(client):
    assert client.get("/docs").status_code == 200


def test_frontend_dashboard_served(client):
    resp = client.get("/")
    assert resp.status_code == 200
    assert "Sri Lanka Disaster" in resp.text


def test_health(client):
    response = client.get("/health")
    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "ok"
    assert data["alerts"] == 1
    assert data["active_alerts"] == 1


def test_status_exposes_feed_failure_reason(client, db_path):
    conn = sqlite3.connect(db_path)
    conn.execute(
        """
        INSERT INTO system_status
            (source_system, last_checked_at, last_success_at, status, last_error)
        VALUES (?, ?, ?, ?, ?)
        """,
        (
            "nbro_landslide",
            "2026-11-28 13:35:00",
            "2026-11-27 13:05:00",
            "degraded",
            "ValueError: AI returned bad JSON",
        ),
    )
    conn.commit()
    conn.close()

    data = client.get("/v1/status").json()
    source = data["meta"]["sources"]["nbro_landslide"]
    assert source["status"] == "degraded"
    assert source["last_error"] == "ValueError: AI returned bad JSON"


def test_all_high_warnings_includes_metrics(client):
    response = client.get("/v1/alerts/all")
    assert response.status_code == 200
    data = response.json()
    assert data["alert_count"] == 1
    alert = data["alerts"][0]
    assert alert["place"] == "Thimbirigasyaya"
    assert alert["severity"] == "high"
    assert alert["bulletin_type"] == "landslide_ew"
    assert alert["metrics"]["affected_families"] == 12
    assert alert["metrics"]["injured"] == 1
    assert alert["metrics"]["houses_partially_damaged"] == 4


def test_place_lookup(client):
    response = client.get("/v1/alerts/place", params={"name": "Thimbirigasyaya"})
    assert response.status_code == 200
    data = response.json()
    assert data["resolved_location"]["p_code"] == "LK1127"
    assert data["alert_count"] == 1
    assert data["has_active_warning"] is True


def test_province_lookup_with_sinhala_lang(client):
    response = client.get("/v1/alerts/province", params={"name": "Western", "lang": "si"})
    assert response.status_code == 200
    data = response.json()
    assert data["resolved_province"]["p_code"] == "LK1"
    assert data["alert_count"] == 1
    assert data["alerts"][0]["hazard_label"] == "නායයෑම්"
    assert data["alerts"][0]["headline_summary"] == "පරීක්ෂණ නිවේදනය"


def test_point_lookup(client):
    response = client.get("/v1/alerts/point", params={"lat": 6.93, "lon": 79.85})
    assert response.status_code == 200
    data = response.json()
    assert data["resolved_location"]["ds_pcode"] == "LK1127"
    assert data["alert_count"] == 1


def test_point_lookup_prefers_within_over_adjacent_polygon(db_path):
    """Regression test: STRtree must use 'within' rather than 'contains' so adjacent DS polygons don't collide."""
    adj_geom = json.dumps(
        {
            "type": "Polygon",
            "coordinates": [[[79.7, 6.9], [79.8, 6.9], [79.8, 7.0], [79.7, 7.0], [79.7, 6.9]]],
        }
    )
    conn = sqlite3.connect(db_path)
    conn.execute(
        f"INSERT INTO places ({PLACE_COLUMNS}) VALUES ({','.join('?' * 13)})",
        ("LK1101", "ds_division", "Colombo", "colombo", "LK1", "Western", "LK11", "Colombo", 79.7, 6.9, 79.8, 7.0, adj_geom),
    )
    conn.commit()
    conn.close()

    with TestClient(main.app) as c:
        resp_east = c.get("/v1/alerts/point", params={"lat": 6.95, "lon": 79.805})
        assert resp_east.status_code == 200
        assert resp_east.json()["resolved_location"]["ds_pcode"] == "LK1127"

        resp_west = c.get("/v1/alerts/point", params={"lat": 6.95, "lon": 79.795})
        assert resp_west.status_code == 200
        assert resp_west.json()["resolved_location"]["ds_pcode"] == "LK1101"


def test_kotmale_alias_place_lookup(db_path):
    geom = json.dumps(
        {
            "type": "Polygon",
            "coordinates": [[[80.5, 7.0], [80.6, 7.0], [80.6, 7.1], [80.5, 7.1], [80.5, 7.0]]],
        }
    )
    conn = sqlite3.connect(db_path)
    conn.executemany(
        f"INSERT INTO places ({PLACE_COLUMNS}) VALUES ({','.join('?' * 13)})",
        [
            ("LK2", "province", "Central", "central", "LK2", "Central", None, None, 80.5, 7.0, 80.6, 7.1, geom),
            ("LK23", "district", "Nuwara Eliya", "nuwaraeliya", "LK2", "Central", "LK23", "Nuwara Eliya", 80.5, 7.0, 80.6, 7.1, geom),
            ("LK2303", "ds_division", "Kothmale East", "kothmaleeast", "LK2", "Central", "LK23", "Nuwara Eliya", 80.5, 7.0, 80.6, 7.1, geom),
            ("LK2321", "ds_division", "Kothmale West", "kothmalewest", "LK2", "Central", "LK23", "Nuwara Eliya", 80.5, 7.0, 80.6, 7.1, geom),
        ],
    )
    conn.execute(
        """
        INSERT INTO alerts (
            document_id, source_system, admin_level,
            province_pcode, province_name, district_pcode, district_name,
            ds_pcode, ds_name, hazard, severity, native_level,
            reason, source_snippet, verification_status
        ) VALUES (1, 'nbro_landslide', 'ds_division', 'LK2', 'Central', 'LK23', 'Nuwara Eliya',
                  'LK2303', 'Kothmale East', 'landslide', 'high', 'Level 2 (Amber)',
                  'Split DS test', 'Kothmale East', 'verified')
        """
    )
    conn.commit()
    conn.close()

    with TestClient(main.app) as c:
        resp = c.get("/v1/alerts/place", params={"name": "Kotmale"})
        assert resp.status_code == 200
        data = resp.json()
        assert data["alert_count"] == 1
        assert len(data["resolved_locations"]) == 2


def test_filtered_alerts_summary_search_geometry_status_events_geojson_cap(client):
    assert client.get("/v1/alerts", params={"hazard": "landslide", "severity": "high"}).json()["alert_count"] == 1
    assert client.get("/v1/alerts", params={"hazard": "flood"}).json()["alert_count"] == 0

    summary = client.get("/v1/summary").json()
    assert summary["total_alerts"] == 1
    assert summary["totals"]["affected_families"] == 12
    assert summary["totals"]["injured"] == 1

    search = client.get("/v1/places/search", params={"q": "Thimb"}).json()
    assert search["results"][0]["p_code"] == "LK1127"

    geom_resp = client.get("/v1/places/LK1127/geometry")
    assert geom_resp.status_code == 200
    etag = geom_resp.headers["etag"]
    assert client.get("/v1/places/LK1127/geometry", headers={"If-None-Match": etag}).status_code == 304

    assert client.get("/v1/status").json()["audit_rejected_count"] == 0
    assert client.get("/v1/events").json()["event_count"] == 0

    geojson = client.get("/v1/alerts/geojson").json()
    assert geojson["type"] == "FeatureCollection"
    assert len(geojson["features"]) == 1

    cap_resp = client.get("/v1/alerts/cap")
    assert cap_resp.status_code == 200
    assert "application/xml" in cap_resp.headers["content-type"]
    root = ET.fromstring(cap_resp.text)
    assert root.tag.endswith("feed")


def test_unknown_place_returns_404(client):
    response = client.get("/v1/alerts/place", params={"name": "Nowhere"})
    assert response.status_code == 404


def test_vercel_entrypoint_and_readonly_tmp_copy(db_path, tmp_path, monkeypatch):
    import importlib.util
    from pathlib import Path

    vercel_tmp_db = tmp_path / "vercel_tmp" / "disaster.db"
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setattr(main, "TMP_DB_PATH", vercel_tmp_db)

    with TestClient(main.app) as c:
        resp = c.get("/health")
        assert resp.status_code == 200
        assert resp.json()["alerts"] == 1
        assert vercel_tmp_db.exists()

    entry_path = Path(__file__).resolve().parents[2] / "api" / "index.py"
    spec = importlib.util.spec_from_file_location("vercel_api_index", entry_path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    assert mod.app.title == main.app.title
    assert len(mod.app.routes) == len(main.app.routes)
