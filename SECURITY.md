# Security Policy

## Supported Versions

Security fixes are applied to the active `2.x` release line on the `main` branch.

| Version | Supported |
| :--- | :---: |
| `2.x` (`main`) | Yes |
| `< 2.0` | No |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues, discussions, or pull requests.

Instead, report vulnerabilities privately using **GitHub Private Vulnerability Reporting**:

- [Submit a private security advisory](https://github.com/janidu-chamod/weather-api/security/advisories/new)

When submitting a report, please include:

- A clear description of the vulnerability and its potential impact
- Affected endpoint(s), file(s), or configuration
- Minimal steps to reproduce or a proof-of-concept request
- Any suggested mitigation, if known

We aim to acknowledge reports within **48 hours** and provide status updates as fixes are prepared and verified.

## Security Architecture & Deployment Guidance

This service is designed as a **public, read-only** disaster & weather alerts API with a narrow attack surface:

- **Read-only HTTP surface:** Only `GET` and `OPTIONS` methods are exposed on `/v1/*`. There are no public write, ingestion, admin, or webhook endpoints on the API server.
- **Least-privilege database tokens:** Production read deployments (such as Vercel serverless instances) should be configured with a **read-only** `TURSO_AUTH_TOKEN`. Write tokens and LLM provider keys (`GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`) should only be stored in trusted scraper environments (such as GitHub Actions secrets).
- **Secrets management:** Never commit `.env` files or hardcode credentials in source code. All keys are loaded from environment variables.
- **Input validation & parameterized queries:** Query and path parameters are strictly validated against allowlisted enums, integer ranges, coordinate bounds, length caps, and ISO-8601 timestamps; parameter names outside the documented set are rejected with `400` instead of being ignored. `GET /v1/alerts/{id}` returns only active, verified, non-superseded alerts; unverified, superseded, or expired IDs return `404`. Database queries use parameterized statements, and OASIS CAP 1.2 XML output escapes all interpolated fields. The synchronous fuzzy place matcher bounds input length and short-circuits on a linear-time character-overlap check before running edit distance, so crafted queries cannot block the event loop.
- **Security headers & rate limiting:** Express removes `X-Powered-By`, sets `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY`, a route-appropriate `Content-Security-Policy` (strict for API responses, nonce-based for the docs page), `Permissions-Policy`, `Cross-Origin-Opener-Policy`, and HSTS on HTTPS requests. In production the `/` and `/map` documents are served as static files from the Vercel CDN, so `vercel.json` `headers` re-apply the same CSP, `Referrer-Policy`, `X-Content-Type-Options`, `X-Frame-Options`, `Permissions-Policy`, and `COOP` for those two paths, plus `nosniff` and a 24-hour edge TTL for `/static/*` and `/favicon.ico`. The Vercel build copies only runtime static assets (`styles.css`, `landing.js`, `map.js`, `images/`) into `public_vercel/static` (excluding HTML documents and dotfiles, matching Express's `STATIC_ASSET_PATH_RE` rule), and `npm run security:check` fails if those page headers, the Vercel staging command, or its 256-character command limits drift. Per-IP rate limiting (`express-rate-limit`, default 300 requests/minute) applies to every API route served by the function; the static dashboard documents and assets bypass the function entirely (they are CDN-served, so abuse is handled at the edge).
- **Supply-chain & CI/CD hardening:** Dependencies and overrides in `package.json` are pinned to exact audited versions, `.npmrc` disables third-party lifecycle install scripts (`ignore-scripts=true`) and sets a 3-day release cooldown (`min-release-age=3`), GitHub Actions are pinned to full commit SHAs and kept current by Dependabot, and workflows enforce `permissions: { contents: read }`, `persist-credentials: false`, explicit `timeout-minutes`, and no `npx`. `scripts/security-check.mjs` validates exact pins, lockfile integrity, workflow token/SHA hygiene, committed-secret patterns, and Vercel/Docker configuration; `scripts/run-tests.mjs` refuses empty test discovery; and `.github/workflows/security.yml` runs weekly `npm audit` checks. `npm run security:check`, `npm run lint`, `npm run build`, and `npm test` all gate both CI and Vercel builds.
- **Upstream TLS verification:** Full TLS certificate verification is enabled by default when fetching official bulletins. Do **not** set `DMC_INSECURE_TLS=1` in production unless explicitly troubleshooting a broken upstream government certificate.

## Out of Scope & Data Disclaimer

- Delays, formatting changes, or inaccurate figures originating from upstream Sri Lankan government PDF bulletins (DMC, NBRO, Department of Meteorology, Irrigation Department) are upstream data issues rather than security vulnerabilities—please open a regular GitHub issue for parser/data bugs.
- This API is an **unofficial automated extraction** and must not be used as the sole source for life-safety or evacuation decisions. Always confirm active alerts with official Sri Lankan authorities (DMC 117).
