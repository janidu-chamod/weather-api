# Security Summary

This audit reviewed the backend API, storage layer, outbound scraper, PDF/document extraction pipeline, and frontend scripts of `weather-api`. Several confirmed logic, availability, sanitization, and parser defects were identified, patched, and covered with regression tests while preserving all existing API contracts.

## Issues Resolved

1. **Write-Lock Deadlock on Transaction Acquisition Failure (`src/store.ts`)**
   - **Impact**: If opening a SQLite/libSQL write transaction threw a transient error (such as a lock contention or connection error), the async write mutex was never released, permanently stalling all subsequent write operations in the process.
   - **Resolution**: Moved `client.transaction("write")` inside the `try { ... } finally { ... }` guard in `DisasterStore.withWriteLock`, ensuring `release()` always executes and `rollback()` / `close()` are guarded when `tx` is undefined.

2. **Incomplete Control-Character Stripping in LLM Headlines (`src/extractor.ts`)**
   - **Impact**: `HEADLINE_CONTROL_CHARS_RE` lacked the global (`/g`) regex flag, so `verifyHeadline` stripped only the first C0/C1 control character or ANSI escape byte while leaving any subsequent control characters intact in persisted and served headlines.
   - **Resolution**: Added the `/g` flag to `HEADLINE_CONTROL_CHARS_RE` so every disallowed control character across the entire headline string is stripped.

3. **Inconsistent UTC vs. Local Timestamp Parsing in District Rollups (`src/app.ts`, `src/store.ts`)**
   - **Impact**: Local `alertIssuedMs` closures inside `/v1/summary` and `/v1/situation-report` only appended `Z` for space-delimited `YYYY-MM-DD HH:MM(:SS)` timestamps. ISO `T`-delimited timestamps without an explicit offset were parsed in the host's local timezone via `Date.parse`, risking stale-row selection when comparing timestamps on non-UTC hosts.
   - **Resolution**: Exported `parseUtcTimestampMs` from `src/store.ts` and replaced both duplicate closures in `src/app.ts` with a shared helper backed by `parseUtcTimestampMs`.

4. **Calendar Rollover & Negative Time Bounds in Report Timestamp Parsing (`src/places.ts`)**
   - **Impact**: `slLocalToUtcDate` permitted day values up to `31` for every month and did not guard against negative or non-integer time fields, causing invalid dates such as February 30 or April 31 to roll over silently into the following month instead of failing validation.
   - **Resolution**: Enforced integer and non-negative lower bounds on all date/time components and added a `Date.UTC` year/month/day round-trip check so out-of-range calendar dates return `null`.

5. **Non-String Query Coercion in Bounded Integer Parameters (`src/app.ts`)**
   - **Impact**: `parseOptionalIntRange` coerced non-string values (`?limit[foo]=5` or repeated parameters `?limit=1&limit=2`) via `String(raw)` rather than rejecting non-string query inputs consistently with the rest of the strict query validators.
   - **Resolution**: Rejected non-string values directly in `parseOptionalIntRange` with HTTP `400` and `Cache-Control: no-store`.

6. **Scraper Outbound URL & Total Request Deadline Hardening (`src/scraper.ts`)**
   - **Impact**: `assertAllowedDmcUrl` validated scheme and host allowlist (`dmc.gov.lk` / `www.dmc.gov.lk`) but permitted embedded URL userinfo credentials or unexpected non-443 ports, and `requestOnce` relied solely on an idle socket timeout rather than an overall request deadline.
   - **Resolution**: Rejected URLs containing credentials (`username` / `password`) or non-443 ports in `assertAllowedDmcUrl`, and added a wall-clock request deadline timer with single-settlement guards in `requestOnce`.

7. **Broken Frontend JSON Syntax Highlighting (`frontend/landing.js`, `frontend/map.js`)**
   - **Impact**: Both `highlightJson` implementations escaped HTML (`"` -> `&quot;`) before matching JSON tokens, breaking `.hl-key` / `.hl-str` string matching and causing unquoted numbers/booleans embedded inside string values to be split and misstyled.
   - **Resolution**: Updated both functions to tokenize raw JSON strings with `matchAll` in a single pass and HTML-escape every unmatched slice and matched token before rendering into `<span class="hl-...">` elements.

## Safeguards Verified

- **Strict Route Query Allow-Listing & Proxy Safety**: All undocumented query parameters return `400` with `Cache-Control: no-store`, `trustProxy` defaults off outside Vercel, OpenAPI servers remain relative (`/`), and CSP/static-asset rules pass automated parity checks (`npm run security:check`).
- **Prompt-Injection & Grounding Controls**: LLM outputs remain isolated inside `UNTRUSTED_DOCUMENT` delimiters and gated by strict schema validation, snippet verification (`verifySnippet`), and headline grounding (`verifyHeadline`).
- **Parameterized Persistence & Safe Cache Paths**: Database queries remain parameterized via libSQL, and extraction cache paths validate 64-character lowercase SHA-256 hex digests plus resolved directory containment.

## PoC Verification

### 1. Write-Lock Deadlock Recovery
- **Verification Steps**:
  1. Instantiated an in-memory `DisasterStore` and mocked the first `client.transaction("write")` call to reject with `SQLITE_BUSY: database is locked`, then delegated subsequent calls to the underlying transaction handler.
  2. Invoked `store.withWriteLock(...)` and confirmed the rejected call propagates the database error without running the callback.
  3. Immediately invoked a second `store.withWriteLock(...)` call and confirmed it acquires the lock and completes normally instead of hanging.
- **Outcome**: Verified in `tests/security-fixes.test.ts` ("withWriteLock releases write mutex cleanly if client.transaction throws").

### 2. Headline Control-Character Sanitization
- **Verification Steps**:
  1. Passed a headline containing multiple distinct C0/C1 control characters (`\u0000`, `\u001b`, `\u0007`, `\u007f`, `\u009b`) distributed across the string to `verifyHeadline`.
  2. Inspected the normalized `headline` output against `/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/`.
- **Outcome**: Confirmed all control bytes are removed across the entire headline (`tests/security-fixes.test.ts`).

### 3. Mixed Timestamp Ordering in Rollup Endpoints
- **Verification Steps**:
  1. Seeded two active `dmc_sitrep` district rows for Colombo (`LK11`), with the older row formatted `"2099-12-01 11:00:00"` and the newer row formatted `"2099-12-01T12:00:00"` (without trailing `Z`).
  2. Queried `/v1/summary?include_sitrep=true` and `/v1/situation-report` over HTTP and asserted that `affected_families` (`250`) and `affected_persons` (`950`) reflect the newer `12:00:00` UTC report.
  3. Confirmed `/v1/alerts?limit[foo]=5` and `/v1/alerts?limit=1&limit=2` return HTTP `400` with `Cache-Control: no-store`.
- **Outcome**: Verified via HTTP integration tests in `tests/security-fixes.test.ts`.

### 4. Calendar Date Rollover Rejection
- **Verification Steps**:
  1. Passed impossible calendar dates `"2026-02-30 10:00"`, `"2026-04-31 08:30"`, and `"31-02-2026 12:00"` to `parseReportTimestamp`.
  2. Verified each returns `null` rather than rolling into March or May, while valid leap-day `"2024-02-29 10:00"` converts cleanly to `"2024-02-29 04:30:00"`.
- **Outcome**: Verified in `tests/security-fixes.test.ts`.

### 5. Outbound DMC URL Restriction
- **Verification Steps**:
  1. Passed URLs with embedded credentials (`https://user:pass@www.dmc.gov.lk/report.pdf`) and non-standard ports (`https://www.dmc.gov.lk:8443/report.pdf`) to `assertAllowedDmcUrl`.
  2. Verified each throws a validation error, while standard `https://www.dmc.gov.lk:443/report.pdf` succeeds.
- **Outcome**: Verified in `tests/security-fixes.test.ts`.

### 6. Frontend JSON Highlighter Rendering & HTML Escaping
- **Verification Steps**:
  1. Executed `highlightJson` from both `frontend/landing.js` and `frontend/map.js` against payloads containing quoted timestamps, booleans, numbers, and `<img src=x onerror=alert(1)>` strings, verifying `.hl-key` / `.hl-str` classes and escaped output.
  2. Rendered `/` and `/map` (Raw JSON view) in headless Chromium at `1440x900` and confirmed key/string highlighting renders cleanly with `0` console errors and `0` console warnings.
- **Outcome**: Verified via unit tests (`tests/security-fixes.test.ts`) and headless browser inspection.
