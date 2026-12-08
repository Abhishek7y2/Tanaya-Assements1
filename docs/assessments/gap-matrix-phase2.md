# Phase 2 gap matrix (from FINAL_ACCEPTANCE_REPORT.md baseline)

Verified by inspection on 2026-12-08. CI run `48017691302` was green (all five
jobs); the docs-only follow-up run could not be re-polled due to unauthenticated
GitHub API rate limiting (403) — recheck pending, code change is docs-only.

| Assessment | Verified current state | Gap | Phase |
| --- | --- | --- | --- |
| 01 UX | SPA views + role-gated nav; `PLATFORM_ADMIN` schema role exists but no console/UI; single-route app, view-state routing | Platform console + backend authorization; App Router route-group structure without rewriting the SPA logic; protected direct URLs | 2, 3 |
| 05 Processing | Whole-body JSON/NDJSON/CSV in one endpoint; counters already incremental; no streaming, no size policy, no benchmark | True streaming (request.stream → line iterator → incremental metrics), 413 policy for JSON, overdue metric, benchmark with memory numbers | 4 |
| 08 Integrations (storage) | Local volume default verified API↔worker; MinIO profile configured on `quay.io/minio/minio` but pull failed (Hub removed, Quay 401 here) | Pull again; if still blocked verify S3 path against a compatible local S3 (s3mock) and keep MinIO profile; upload/download/cross-tenant/delete/restart checks | 5 |
| 08 Email | SMTP provider (host/port/secure/auth) + console fallback + Mailpit live; no explicit TLS/timeout config | TLS options, timeouts, config builder + unit tests; real provider stays NOT VERIFIED (no credentials) | 6 |
| 07 Realtime | In-process bus, in-process ticket map — single instance only | Redis pub/sub distribution + Redis-backed tickets; graceful degradation; two-instance live verification | 7 |
| 10 Git | Meaningful commits, green CI; no PR/issue templates or branch guidance | Templates + CONTRIBUTING (branch workflow, conventions, protection recommendations); no fabricated reviews | 9 |
| 14 Deployment | Compose + docs ready; no proxy config file, no backup script | Versioned nginx example (validated), backup script, scheduling docs; hosted run stays blocked on owner server/domain | 8 |
| 03/04 Security | Org roles enforced server-side; platform role unused | `requirePlatformAdmin` — explicit platform check, never inferred from org role; negative tests | 2 |

Non-goals: no rewrite of the SPA, no new frameworks, no destructive DB operations,
no production deploy, no invented credentials or reviews.
