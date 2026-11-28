import sqlite3

import pymupdf

import extractor
import places_utils


def test_get_gemini_model_default_and_override(monkeypatch):
    monkeypatch.delenv("GEMINI_MODEL", raising=False)
    assert extractor.get_gemini_model() == "gemini-3.5-flash-lite"
    monkeypatch.setenv("GEMINI_MODEL", "gemini-3.8-pro")
    assert extractor.get_gemini_model() == "gemini-3.8-pro"


def test_api_keys_are_env_only_and_provider_selection(monkeypatch):
    monkeypatch.delenv("OPENROUTER_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("LLM_PROVIDER", raising=False)
    monkeypatch.setattr(extractor, "LLM_PROVIDER", "auto")

    assert not hasattr(extractor, "OPENROUTER_API_KEY")
    assert not hasattr(extractor, "GEMINI_API_KEY")

    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-test")
    monkeypatch.setenv("GEMINI_API_KEY", "gm-test")

    assert extractor.get_openrouter_api_key() == "sk-or-test"
    assert extractor.get_gemini_api_key() == "gm-test"
    assert extractor.get_llm_provider() == "openrouter"

    monkeypatch.setenv("LLM_PROVIDER", "gemini")
    assert extractor.get_llm_provider() == "gemini"


def test_openrouter_extraction_and_auto_fallback_to_gemini(monkeypatch):
    sample_json = (
        '```json\n'
        '{"issued_at": "2026-11-27 10:00", "expires_at": null, '
        '"headline_summary": "Ok", "alerts": []}\n'
        '```'
    )

    class FakeResp:
        status_code = 200
        text = ""

        def raise_for_status(self):
            return None

        def json(self):
            return {"choices": [{"message": {"content": sample_json}}]}

    monkeypatch.delenv("LLM_PROVIDER", raising=False)
    monkeypatch.setattr(extractor, "LLM_PROVIDER", "auto")
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-test")
    monkeypatch.setenv("GEMINI_API_KEY", "gm-test")
    monkeypatch.setattr(extractor.httpx, "post", lambda *a, **kw: FakeResp())

    report = extractor.extract_report("Some PDF text", "dmc_sitrep")
    assert report.headline_summary == "Ok"

    # When OpenRouter errors in auto mode and Gemini key exists, fall back to Gemini.
    def boom(*a, **kw):
        raise RuntimeError("rate limited")

    monkeypatch.setattr(extractor.httpx, "post", boom)
    monkeypatch.setattr(
        extractor,
        "extract_with_gemini",
        lambda raw, src: extractor.ExtractedReport(
            issued_at="2026-11-27 10:00",
            headline_summary="Gemini fallback",
            alerts=[],
        ),
    )
    fallback_report = extractor.extract_report("Some PDF text", "dmc_sitrep")
    assert fallback_report.headline_summary == "Gemini fallback"


def test_normalize_name():
    assert extractor.normalize_name("Ganga Ihala Korale") == "gangaihalakorale"
    assert extractor.normalize_name("Kotmale East (Stage 2)") == "kotmaleeast"
    assert extractor.normalize_name("Walapane 12") == "walapane"


def test_to_utc_timestamp_converts_sri_lanka_time():
    assert places_utils.to_utc_timestamp("2026-11-27T16:00") == "2026-11-27 10:30:00"
    assert places_utils.to_utc_timestamp("2026-11-27 23:30") == "2026-11-27 18:00:00"
    assert places_utils.to_utc_timestamp("2026-11-27T10:30:00Z") == "2026-11-27 10:30:00"
    assert places_utils.to_utc_timestamp(None) is None


def test_verify_snippet():
    text = "Bulathsinhala and\nPalindanuwara\nLevel 1 (Yellow)\nBadulla\nHaldummulla, Welimada"
    assert extractor.verify_snippet("Bulathsinhala and Palindanuwara", text) == "verified"
    assert extractor.verify_snippet("Badulla | Haldummulla, Welimada", text) == "verified"
    assert extractor.verify_snippet("Made up village", text) == "unverified_snippet"


def test_metric_bounds():
    item = extractor.ExtractedAlertItem(
        location_name="Colombo",
        admin_level="district",
        hazard="flood",
        severity="high",
        native_level="Level 2",
        reason="Test",
        source_snippet="Colombo",
        deaths=4,
        injured=3,
        houses_partially_damaged=90,
        rainfall_mm=120.5,
    )
    assert extractor.validate_metric_bounds(item) is None
    item.deaths = 99_999_999
    assert "deaths" in extractor.validate_metric_bounds(item)
    item.deaths = 0
    item.injured = -1
    assert "injured" in extractor.validate_metric_bounds(item)


def test_place_resolver(db_path):
    conn = sqlite3.connect(db_path)
    resolver = extractor.PlaceResolver(conn)
    place = resolver.resolve("Thimbirigasyaya", "ds_division", "Colombo")
    assert place is not None
    assert place["p_code"] == "LK1127"
    assert place["province_name"] == "Western"
    assert resolver.resolve("Nowhere", "ds_division", "Colombo") is None
    conn.close()


def test_ingest_pdf_without_api_key_records_events_and_cache(db_path, tmp_path, monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)

    def forbidden_client():
        raise AssertionError("Gemini client must not be called when a report is supplied")

    monkeypatch.setattr(extractor, "get_genai_client", forbidden_client)

    pdf_path = tmp_path / "bulletin.pdf"
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text(
        (72, 72),
        "Landslide Early Warning\nThimbirigasyaya\nLevel 2 (Amber)\n"
        "Divisional Secretariat Division and surrounding areas.\n",
    )
    doc.save(pdf_path)
    doc.close()

    report = extractor.ExtractedReport.model_validate(
        {
            "issued_at": "2026-11-27 16:00",
            "expires_at": "2026-11-28 16:00",
            "headline_summary": "Test bulletin",
            "alerts": [
                {
                    "location_name": "Thimbirigasyaya",
                    "parent_district": "Colombo",
                    "admin_level": "ds_division",
                    "hazard": "landslide",
                    "severity": "high",
                    "native_level": "Level 2 (Amber)",
                    "reason": "Test reason",
                    "source_snippet": "Thimbirigasyaya",
                }
            ],
        }
    )

    result = extractor.ingest_pdf(pdf_path, "nbro_landslide", "test://new-bulletin", report=report)
    assert result["status"] == "ingested"
    assert result["bulletin_type"] == "landslide_ew"
    assert result["alerts_inserted"] == 1
    assert result["unverified_snippets"] == 0
    assert result["rejected"] == []

    conn = sqlite3.connect(db_path)
    assert conn.execute("SELECT COUNT(*) FROM alerts").fetchone()[0] == 2
    row = conn.execute("SELECT issued_at, expires_at FROM documents WHERE id = ?", (result["document_id"],)).fetchone()
    assert row == ("2026-11-27 10:30:00", "2026-11-28 10:30:00")
    conn.close()

    assert len(list((tmp_path / "cache").glob("*.json"))) == 1


def test_superseding_is_scoped_by_bulletin_type(db_path, tmp_path):
    def make_pdf(name: str, text: str):
        p = tmp_path / name
        d = pymupdf.open()
        d.new_page().insert_text((72, 72), text)
        d.save(p)
        d.close()
        return p

    adv_pdf = make_pdf("adv.pdf", "THUNDERSTORMS Amber warning\nColombo\nAll DSs\nSevere lightning expected.")
    adv_report = extractor.ExtractedReport.model_validate(
        {
            "issued_at": "2026-11-27 12:01",
            "expires_at": "2026-11-27 23:30",
            "bulletin_type": "thunderstorm_advisory",
            "headline_summary": "Thunderstorm advisory",
            "alerts": [
                {
                    "location_name": "Colombo",
                    "admin_level": "district",
                    "hazard": "lightning",
                    "severity": "high",
                    "native_level": "Amber",
                    "reason": "Severe lightning",
                    "source_snippet": "Colombo",
                }
            ],
        }
    )
    fc_pdf = make_pdf("fc.pdf", "Weather Forecast\nWestern\nShowers expected in Western province.")
    fc_report = extractor.ExtractedReport.model_validate(
        {
            "issued_at": "2026-11-27 16:00",
            "expires_at": None,
            "bulletin_type": "general_forecast",
            "headline_summary": "General forecast",
            "alerts": [
                {
                    "location_name": "Western",
                    "admin_level": "province",
                    "hazard": "heavy_rain",
                    "severity": "low",
                    "native_level": "Showers",
                    "reason": "Routine forecast",
                    "source_snippet": "Western",
                }
            ],
        }
    )

    r1 = extractor.ingest_pdf(adv_pdf, "meteo_advisory", "test://adv", report=adv_report)
    r2 = extractor.ingest_pdf(fc_pdf, "meteo_advisory", "test://fc", report=fc_report)

    conn = sqlite3.connect(db_path)
    sup = conn.execute(
        "SELECT id, is_superseded FROM documents WHERE id IN (?, ?) ORDER BY id",
        (r1["document_id"], r2["document_id"]),
    ).fetchall()
    conn.close()
    assert sup == [(r1["document_id"], 0), (r2["document_id"], 0)]


def test_openrouter_retries_rate_limited_requests(monkeypatch):
    import httpx

    calls = []

    class FakeResp:
        status_code = 200
        text = ""

        def raise_for_status(self):
            return None

        def json(self):
            return {
                "choices": [
                    {
                        "message": {
                            "content": '{"issued_at": "2026-11-27 10:00", "headline_summary": "Ok", "alerts": []}'
                        }
                    }
                ]
            }

    class RateLimitedResp:
        status_code = 429
        text = "rate limited"

        def raise_for_status(self):
            request = httpx.Request("POST", extractor.OPENROUTER_API_URL)
            raise httpx.HTTPStatusError(
                "rate limited", request=request, response=httpx.Response(429, request=request)
            )

    def flaky_post(*args, **kwargs):
        calls.append(1)
        return RateLimitedResp() if len(calls) == 1 else FakeResp()

    monkeypatch.setenv("LLM_PROVIDER", "openrouter")
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-test")
    monkeypatch.setattr(extractor, "LLM_MAX_ATTEMPTS", 2)
    monkeypatch.setattr(extractor, "LLM_RETRY_BACKOFF_SEC", 0)
    monkeypatch.setattr(extractor.httpx, "post", flaky_post)

    report = extractor.extract_report("Some PDF text", "dmc_sitrep")
    assert report.headline_summary == "Ok"
    assert len(calls) == 2


def test_scanned_pdf_uses_gemini_vision(monkeypatch):
    from types import SimpleNamespace

    calls = []

    class FakeModels:
        def generate_content(self, **kwargs):
            calls.append(kwargs)
            return SimpleNamespace(
                text='{"issued_at": "2026-11-27 16:00", "headline_summary": "Scanned PDF", "alerts": []}'
            )

    class FakeClient:
        models = FakeModels()

    monkeypatch.setattr(extractor, "get_gemini_api_key", lambda: "gm-test")
    monkeypatch.setattr(extractor, "get_genai_client", lambda: FakeClient())

    report = extractor.extract_report_from_pdf(b"%PDF-1.4 scanned", "", "nbro_landslide")
    assert report.headline_summary == "Scanned PDF"
    assert "scanned" in calls[0]["contents"][0].lower()
    assert len(calls[0]["contents"]) == 2


def test_nbro_timestamp_helpers():
    assert extractor.parse_report_timestamp("28-11-2026, 16:00 hrs") == "2026-11-28 10:30:00"
    assert extractor.parse_report_timestamp("not a date") is None
    issued, expires = extractor.validity_period_from_text(
        "Validity Period: From 16:00 hrs on 28.11.2026 To 16:00 hrs on 29.11.2026"
    )
    assert (issued, expires) == ("2026-11-28 10:30:00", "2026-11-29 10:30:00")


def test_ingest_uses_validity_header_fallback(db_path, tmp_path):
    pdf_path = tmp_path / "validity.pdf"
    doc = pymupdf.open()
    doc.new_page().insert_text(
        (72, 72),
        "Landslide Early Warning\n"
        "Validity Period: From 16:00 hrs on 28.11.2026 To 16:00 hrs on 29.11.2026\n",
    )
    doc.save(pdf_path)
    doc.close()

    report = extractor.ExtractedReport.model_validate(
        {
            "issued_at": "28-11-2026, 16:00 hrs",
            "expires_at": None,
            "headline_summary": "NBRO bulletin",
            "alerts": [],
        }
    )
    result = extractor.ingest_pdf(
        pdf_path, "nbro_landslide", "test://validity", report=report
    )
    conn = sqlite3.connect(db_path)
    row = conn.execute(
        "SELECT issued_at, expires_at FROM documents WHERE id = ?",
        (result["document_id"],),
    ).fetchone()
    conn.close()
    assert row == ("2026-11-28 10:30:00", "2026-11-29 10:30:00")
