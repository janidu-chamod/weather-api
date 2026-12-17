# Roadmap

Planned work for the Sri Lanka Disaster & Weather Alerts API, plus the decisions
behind what is **not** being built yet.

This is a direction document, not a schedule. Items move between sections when a
trigger fires or a decision changes; nothing here is a commitment until it has a
concrete acceptance criterion.

- **Last reviewed:** 2026-12-18
- **Production today:** Vercel (static dashboard + read-only function) with Turso,
  ingestion by a GitHub Actions workflow triggered every 30 minutes.
- **Status legend:** `now` = actively being worked · `next` = agreed, waiting on a
  trigger · `later` = deliberate, needs a decision · `not planned` = rejected.

## Operating principles

1. **Safety over speed.** A slow, verifiable deploy is better than a fast one that
   can silently weaken production. Build gates are expected to fail loudly.
2. **Read-only by default.** The public API never writes. Only the scraper holds
   write credentials.
3. **No new infrastructure without a measured need.** Redis, replicas, queues and
   extra services are rejected until an actual limit is hit.
4. **Keep the exit affordable.** Vercel is the current host, not a permanent
   identity: the app must stay runnable as a plain Node.js process in a container.

## Now

| Item | Why | Done when |
|---|---|---|
| Enable secret-scanning **non-provider patterns** and **validity checks** | The REST API accepts the PATCH but ignores both fields; only the GitHub UI applies them | Both rows read `Enabled` in Settings → Code security and analysis |
| Post-deploy smoke test | The 2026-12 query-parameter regression returned `400` for every `/v1/*` request while Vercel still reported `success`. CI only tests Express directly, never production | A scheduled workflow checks `/health`, one `/v1` endpoint, one rejected unknown parameter, and one static asset, and fails visibly on regression |
| Decide whether `main` requires pull requests | Direct pushes are allowed today; deletion and force-push are blocked by the `protect-main` ruleset | Decision recorded in the log below (either keep direct pushes or enable required checks) |

## Next

Each item has an explicit trigger. Until then it stays out of the codebase.

| Item | Trigger | Sketch |
|---|---|---|
| Edge rate limiting | Sustained abuse or traffic beyond what the per-instance limiter can absorb | Vercel Firewall (Pro) or Cloudflare in front; `express-rate-limit` is per-instance and cannot stop a distributed flood |
| Pre-render `/docs` | Docs traffic becomes a meaningful share of invocations | Build-time HTML with a `sha256` CSP hash and CDN caching; removes the last per-visit function invocation |
| Uptime and error alerting | Any silent outage, or before the first self-hosted deployment | External uptime check on `/health` and `/v1/status`; alert on non-200, `data_status != live`, or a stale `last_success_at` |

## Later: self-hosting on Docker

Docker is the **last** track: it starts only after v1 is complete and a trigger
below fires. Until then the Docker files are left as-is as a portable fallback,
with no image work and no deployment.

### Entry condition: v1 is done

- [ ] The v1 API surface is frozen; no breaking contract changes are planned
- [ ] Security follow-ups from `## Now` are closed (secret scanning, smoke test,
      pull-request decision)
- [ ] Production has stayed healthy for at least 14 consecutive days
      (`data_status: live`, no silent SQLite fallback, no repeated scraper failures)
- [ ] This roadmap has been reviewed and Docker is explicitly promoted to `next`

### Why consider it

- A single always-on process: no cold starts, no per-request duration limit, no
  function invocation budget.
- The scraper can run next to the API on one host with one schedule, instead of
  depending on an external cron service calling GitHub Actions.
- A local SQLite database becomes viable, removing the Turso dependency (and its
  read-only-token split) if that is ever preferable.
- Full control of region, reverse proxy, TLS, and network policy.

### Triggers (start when any is true)

- The external 30-minute trigger becomes unreliable, rate-limited, or paid.
- Vercel + Turso cost or quotas exceed an agreed monthly ceiling.
- The API needs to run where it can reach a private resource, or data must stay on
  infrastructure we control.
- A write path is added to the public service (this would also require a redesign
  of the read-only token model).

### What already exists

- `Dockerfile`: Digest-pinned `node:22-slim`, copies `.npmrc`, runs `npm ci --no-audit --no-fund --ignore-scripts`, builds TypeScript + Tailwind CSS, prunes dev dependencies, drops privileges via `USER node`, exposes port 3000, and defines a `HEALTHCHECK` against `/health`.
- `docker-compose.yml`: `api` plus a `scraper` container running `--loop`, sharing
  a `./data` volume and environment variables.
- Neither is built in CI, deployed anywhere, or covered by tests today.

### Gaps to close before it is production-ready

| Area | Gap | Done when |
|---|---|---|
| Image hygiene | Single-stage image (`build` + `prune` in one stage); no CI image vulnerability scan | Multi-stage build (builder + runtime), image scan clean in CI |
| Least privilege | The `api` container receives LLM keys, and both containers get the same Turso token | API receives only a read-only Turso token and no LLM keys; scraper secrets are separate |
| TLS and edge | No reverse proxy, certificate handling, or request-size/rate limits in front of the API | Caddy or Traefik with automatic certificates; HSTS, body limits and rate limits verified with `curl`; header parity with the current Vercel responses |
| Persistence | The compose volume is unused in Turso mode; SQLite backup/restore and WAL behavior are untested | Backend choice recorded; backup and restore drill documented; SQLite WAL checkpointing and single-writer access verified |
| Scheduling | `cli-scrape.ts --loop` hardcodes 20 minutes while production ingestion runs every 30 (only `server.ts` reads `SCRAPE_INTERVAL_MINUTES`); no overlap protection between hosts | Exactly one scheduler of record; interval read from configuration; overlap lock; repeated-failure alerting |
| Delivery | No image registry, digests, or rollback path | GHCR publish on tag, deploy by digest, documented rollback to the previous digest |
| Observability | Only `/health` and GitHub Actions logs | Uptime check, retained logs, disk and database-size alerts |
| Migration | No cutover or rollback plan | Parallel run of at least one week with matching counts; DNS cutover checklist; Vercel kept warm as rollback |

### Acceptance criteria

- [ ] Image builds reproducibly and passes a vulnerability scan
- [ ] API runs read-only, as a non-root user, with no scraper secrets
- [ ] TLS, HSTS, CSP, CORS and rate-limiting behaviour match the current deployment
- [ ] Backup and restore of the chosen database is demonstrated, not just documented
- [ ] The scraper runs once per interval with no duplicate ingestion across hosts
- [ ] The post-deploy smoke test passes against the container
- [ ] Rollback to Vercel is documented and rehearsed
- [ ] README and SECURITY.md describe the container deployment

### Shape of the work

1. **Make the image honest** — multi-stage, non-root, `.npmrc`, digest pin, CI
   build and scan. No deployment; this is the first task after promotion.
2. **Run it in staging** — compose on a small host, verify header and API parity,
   run the scraper on the same schedule, restore a backup.
3. **Parallel production** — serve read traffic from both, compare counts, then
   cut DNS over. Keep Vercel deployed as rollback for a few weeks before removing.

## Not planned

| Idea | Reason |
|---|---|
| Redis / Vercel KV | CDN + in-memory LRU + ETag already cover the read path |
| Turso embedded replicas | Cold-start sync on serverless with no measured benefit at this size |
| Kubernetes | One API and one scraper do not justify the operational surface |
| Synthetic `degraded` status when Turso is missing | Deliberately declined; the missing environment variable is the real failure and should stay visible |
| Hardening the Docker files right now | Deferred until v1 is complete; Docker is the last track and no image work starts before that |

## Decision log

| Date | Decision | Why |
|---|---|---|
| 2026-12-18 | Enriched `GET /v1/alerts/cap` to match `/v1/alerts/geojson` filters with `lang` localization, CAP metadata parameters, `<certainty>` (`Observed` for SitReps / `Likely` for live warnings), urgency mapping, and WGS84 `<polygon>` areas | Makes the CAP 1.2 Draft feed useful to aggregators while preserving `<status>Draft</status>` and unofficial-extraction semantics |
| 2026-12-18 | Hardened alert lookup/filtering and split cumulative SitRep families: `/v1/alerts/:id` hides unverified, superseded, and expired rows; `/v1/summary` reports `sitrep_totals` and `drought_sitrep_totals` separately and excludes drought impacts from `totals`/`by_district`; `/v1/situation-report` selects one family via `bulletin_type` | Keeps cumulative drought summaries from mixing with weather alerts or regular SitReps while keeping public responses strict and predictable |
| 2026-12-18 | Added deterministic DMC SitRep parsing/reconciliation, drought-specific family detection, and synced OpenAPI/website/Bruno/tests (110 tests) | Reduces LLM dependency and locks regular-vs-drought SitRep and CAP filter behavior against regressions |
| 2026-12-18 | Moved Vercel staging into `scripts/stage-vercel.mjs` and extended `npm run security:check` to verify `vercel.json` page-header parity, static-asset rules, command length limits, and Dockerfile hardening | Keeps the deploy command within Vercel's 256-character limit and fails builds when header or staging configuration drifts |
| 2026-12-17 | Added `alert_kind`, `include_sitrep` (`default=true`), and `GET /v1/situation-report`; aligned `/map` and `/` defaults with the API | Keeps cumulative DMC Situation Reports distinct from live early warnings (`has_live_warning` vs. `has_situation_report`) without breaking existing API consumers; `/map` checks SitRep on by default with real severity colors underneath live warnings |
| 2026-12-10 | Vercel remains the production host; Docker is the last track, started only after v1 is complete | The static dashboard is CDN-served at zero invocation cost, the API is read-only, and Turso removes database operations. Self-hosting adds TLS, backups, monitoring and scheduling work with no current user-facing benefit; finish v1 first. |
| 2026-12-09 | Dashboard pages and assets are served from the CDN; only `/v1/*`, `/health`, `/openapi.json` and `/docs` reach the function | A catch-all rewrite started a function for every asset request |
| 2026-12-09 | No shared cache (Redis/KV) and no embedded replicas | No measured need; adds a dependency and a failure mode |
| 2026-12-09 | Unknown query parameters are rejected with `400` | Typos were silently ignored; each URL variant also created a separate CDN cache entry |

## Reviewing this file

Review quarterly, and immediately when a trigger fires. When an item is finished,
record the outcome in the decision log rather than deleting the context. If an item
has been `next` for two reviews without a trigger, either name the trigger or move
it to `not planned`.
