import re
from datetime import datetime, timedelta, timezone
from typing import Optional

SL_TZ = timezone(timedelta(hours=5, minutes=30))

# Canonical normalized_name -> list of target normalized_names in `places`
PLACE_ALIASES: dict[str, list[str]] = {
    "kotmale": ["kothmaleeast", "kothmalewest"],
    "kothmale": ["kothmaleeast", "kothmalewest"],
    "panduwasnuwara": ["panduwasnuwaraeast", "panduwasnuwarawest"],
    "rathnapura": ["ratnapura"],
    "killinochchi": ["kilinochchi"],
    "mulaitivu": ["mullaitivu"],
    "thumpane": ["tumpane"],
    "udadumbara": ["ududumbara"],
    "udapalata": ["udapalatha"],
    "patadumbara": ["pathadumbara"],
    "patahewaheta": ["pathahewaheta"],
    "ambangamuwakorale": ["ambagamuwakorale"],
    "mundala": ["mundel"],
    "tanamalwila": ["thanamalwila"],
    "wiraketiya": ["weeraketiya"],
}

# DS-level fallbacks when an advisory names a district capital as a DS division
DS_CAPITAL_ALIASES: dict[str, list[str]] = {
    "kandy": ["gangawatakorale"],
    "galle": ["galle4gravets"],
    "matara": ["matarafourgravets"],
}

BULLETIN_TYPES = (
    "sitrep",
    "drought_sitrep",
    "landslide_ew",
    "general_forecast",
    "heavy_rain_advisory",
    "thunderstorm_advisory",
    "marine_advisory",
    "advisory",
)

HAZARD_LABELS: dict[str, dict[str, str]] = {
    "en": {
        "flood": "Flood",
        "landslide": "Landslide",
        "heavy_rain": "Heavy Rain",
        "strong_wind": "Strong Wind",
        "lightning": "Severe Lightning",
        "heat": "Extreme Heat",
        "general_disaster": "Disaster Alert",
    },
    "si": {
        "flood": "ගංවතුර",
        "landslide": "නායයෑම්",
        "heavy_rain": "තද වැසි",
        "strong_wind": "තද සුළං",
        "lightning": "ප්‍රබල අකුණු",
        "heat": "අධික උෂ්ණත්වය",
        "general_disaster": "ආපදා නිවේදනය",
    },
    "ta": {
        "flood": "வெள்ளம்",
        "landslide": "மண்சரிவு",
        "heavy_rain": "கனமழை",
        "strong_wind": "பலத்த காற்று",
        "lightning": "கடும் மின்னல்",
        "heat": "அதிக வெப்பம்",
        "general_disaster": "பேரிடர் எச்சரிக்கை",
    },
}

SEVERITY_LABELS: dict[str, dict[str, str]] = {
    "en": {"high": "High", "low": "Low / Advisory"},
    "si": {"high": "ඉහළ අවදානම", "low": "අඩු / අවධානය"},
    "ta": {"high": "உயர் எச்சரிக்கை", "low": "குறைந்த / ஆலோசனை"},
}


def normalize_name(name: str) -> str:
    cleaned = re.sub(r"\(.*?\)", "", name)
    cleaned = re.sub(r"\s+\d+$", "", cleaned)
    return re.sub(r"[^a-z0-9]", "", cleaned.lower())


def to_utc_timestamp(value: Optional[str]) -> Optional[str]:
    """Normalize date/time strings (assumed Asia/Colombo +05:30 if naive) to UTC 'YYYY-MM-DD HH:MM:SS'."""
    if not value or not value.strip():
        return None
    raw = value.strip()
    if raw.endswith("Z"):
        raw = raw[:-1] + "+00:00"

    parsed: Optional[datetime] = None
    try:
        parsed = datetime.fromisoformat(raw)
    except ValueError:
        for fmt in (
            "%Y-%m-%d %H:%M:%S",
            "%Y-%m-%d %H:%M",
            "%Y-%m-%d",
            "%d-%m-%Y %H:%M",
            "%d.%m.%Y %H:%M",
            "%d-%m-%Y",
            "%d.%m.%Y",
        ):
            try:
                parsed = datetime.strptime(raw, fmt)
                break
            except ValueError:
                continue

    if parsed is None:
        return value.strip()

    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=SL_TZ)

    return parsed.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def infer_bulletin_type(
    source_system: str,
    source_url: Optional[str] = None,
    headline: str = "",
    raw_text: str = "",
) -> str:
    """Classify a document into a granular bulletin type so mixed feeds do not overwrite each other."""
    if source_system == "dmc_sitrep":
        return "sitrep"
    if source_system == "nbro_landslide":
        return "landslide_ew"

    haystack = f"{source_url or ''} {headline} {raw_text[:2500]}".lower()
    if any(tok in haystack for tok in ("thunderstorm", "lightning", "lla26", "severe_lightning")):
        return "thunderstorm_advisory"
    if any(tok in haystack for tok in ("heavy_rain_advisory", "heavy rain advisory", "warning for heavy rain")):
        return "heavy_rain_advisory"
    if any(tok in haystack for tok in ("naval and fishing", "sea area", "fishermen", "deep depression", "cyclonic")):
        return "marine_advisory"
    if any(tok in haystack for tok in ("weather_report", "weather forecast", "general weather")):
        return "general_forecast"
    return "advisory"
