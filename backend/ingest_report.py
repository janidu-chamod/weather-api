"""Ingest a PDF using a pre-extracted report JSON (no Gemini API key needed)."""

import argparse
import json
from pathlib import Path

from extractor import ExtractedReport, ingest_pdf


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", help="Path to the source PDF")
    parser.add_argument("report", help="Path to a JSON file matching ExtractedReport")
    parser.add_argument(
        "--source-system",
        required=True,
        choices=("dmc_sitrep", "nbro_landslide", "meteo_advisory"),
    )
    parser.add_argument("--source-url", default=None)
    parser.add_argument("--bulletin-type", default=None)
    args = parser.parse_args()

    payload = json.loads(Path(args.report).read_text(encoding="utf-8"))
    if args.bulletin_type and not payload.get("bulletin_type"):
        payload["bulletin_type"] = args.bulletin_type

    report = ExtractedReport.model_validate(payload)
    result = ingest_pdf(
        args.pdf,
        source_system=args.source_system,
        source_url=args.source_url,
        report=report,
    )
    print(result)


if __name__ == "__main__":
    main()
