# WorkSphere Phase 2 — Current-State Gap Audit

**Date:** 2026-12-08 · **Branch:** `master` @ `d82231b` · **Type:** read-only audit (no implementation in this step)
**Baseline documents:** `docs/PRD_AND_PROJECT_PLAN.md`, `FINAL_ACCEPTANCE_REPORT.md` (pre–Phase 2, see F-01), `docs/assessments/evidence-index.md`, `docs/assessments/gap-matrix-phase2.md`
**Classification key:** CONFIRMED DEFECT · INCOMPLETE IMPLEMENTATION · NOT VERIFIED · DOCUMENTATION INCONSISTENCY · ACCEPTED LIMITATION

## Executive summary

The repository is substantially more complete than the baseline
`FINAL_ACCEPTANCE_REPORT.md` describes: since that report was written, the
platform-admin backend/frontend, Redis multi-instance realtime, streaming
processor, and S3 verification against S3Mock have landed and been tested
locally. The main remaining gaps are **external** (hosted deployment, MinIO
registry access, real SMTP credentials, repository-admin settings) plus a
small set of documentation-sync defects (stale report statuses, platform
routes missing from generated OpenAPI). No code-level tenant-isolation or
authorization defect was found during this audit. CI runs #3 (`96e228f`) and
#4 (`5c55622`) completed successfully; run #5 (`d82231b`) was still in
progress at audit snapshot time and is therefore **NOT VERIFIED** here.

## Method and files inspected

- Git: `git log --oneline -12`, clean tree at `d82231b`; remote
  `Abhishek7y2/Tanaya-Assements1`.
- PRD: `docs/PRD_AND_PROJECT_PLAN.md` §§10–12 (definition of done, delivery
  plan, test/evidence plan).
- Web: `apps/web/src/app/layout.tsx`, `apps/web/src/app/(workspace)/page.tsx`,
  `apps/web/src/app/(platform)/platform/page.tsx`,
  `apps/web/src/components/platform-console.tsx`, `apps/web/src/lib/api.ts`,
  `apps/web/e2e/{login,route-guards}.spec.ts`.
- API: `services/api/src/app.ts`, `auth/auth-middleware.ts`
  (`requireAuth`, `requireOrganization`, `requireOrganizationRole`,
  `requirePlatformAdmin`), `platform/platform-router.ts`
  (`/platform/overview`, `/platform/organizations`, status PATCH),
  `provision-platform-admin.ts`, `organizations/{settings,realtime,exports}-router.ts`,
  `realtime/realtime-bus.ts` (`publishOrganizationEvent`,
  `ensureRedisClients`, `createRealtimeTicket`, `consumeRealtimeTicket`),
  `notifications/{email-provider,notification-queue,notification-processor}.ts`,
  `storage/attachment-storage.ts` (`LocalAttachmentStorage`,
  `S3AttachmentStorage.ensureBucket/put/get/delete`, `getAttachmentStorage`),
  queues (attempts/backoff in all four `*-queue.ts`).
- Python: `services/analytics/src/worksphere_analytics/main.py`
  (`_iter_body_lines`, `_ActivityProcessor.feed/result`,
  `process_task_activity`), `tests/test_analytics.py`, `scripts/benchmark_processor.py`.
- Data: `services/api/prisma/schema.prisma` (24 models), 10 migrations.
- Infra: `docker-compose.yml` (profiles `s3`, `s3mock`), three Dockerfiles,
  `.github/workflows/ci.yml` (5 jobs), `infra/deploy/{nginx.conf.example,backup.sh}`.
- Tests inventory: API unit 4 files/11 tests; integration 4 files/6 tests;
  Python 2 files/13 tests; Playwright 2 files/4 tests.

## Mandatory checks — answers from evidence

### 1. Platform Admin backend/frontend — actually complete?

Backend: **complete and verified.** `requirePlatformAdmin` checks
`platformRole === PLATFORM_ADMIN` only (never inferred from org role);
overview/list/detail/status endpoints are tenant-explicit and audit-logged
(`PLATFORM_ORGANIZATION_STATUS_CHANGED`); integration test proves
owner/auditor → 403, suspend → member access 404, reactivate → 200.
Provisioning is env-only (`provision:platform-admin`) and was exercised to
create the local admin. Frontend: `/platform` route + console component
(stats, org table, suspend/reactivate with confirm), sidebar entry only for
`PLATFORM_ADMIN`, org-less admin entry from the no-organization screen;
screenshot `docs/evidence/platform-console.png`. Residual gap: per-role
Next.js _layouts_ do not exist (see F-04).

### 2. CSV/NDJSON truly streamed end-to-end?

**Yes for NDJSON/CSV.** `process_task_activity` iterates `request.stream()`
through an incremental UTF-8 decoder, splits lines as chunks arrive, and
feeds one record at a time into `_ActivityProcessor` (counters only;
per-due-date counter for overdue). Chunk-boundary tests (records split
across transport chunks) pass for both formats. Whole-document JSON remains
buffered **by design** with a hard cap (`PROCESSOR_MAX_JSON_BYTES`,
default 10 MiB → HTTP 413); this is documented, not hidden. Benchmark:
~11k records/sec flat to 1M records, ~0.03 MiB traced peak
(`docs/PROCESSING_BENCHMARK.md`). Caveat: streaming CSV does not support
quoted fields with embedded newlines (F-09).

### 3. MinIO upload/download/delete/restart persistence?

**NOT VERIFIED for MinIO.** `quay.io/minio/minio` returned 401 on pull
(twice) and `minio/minio` no longer exists on Docker Hub, so the MinIO
container never started in this environment. The identical S3 code path was
verified against Adobe S3Mock: upload → download (content match) → worker
export → download → cross-tenant 404 → delete → 404 all pass
(`scripts/verify-s3-storage.mjs`, run 2026-12-08). **Restart persistence
failed on S3Mock** (objects gone after container restart — S3Mock in-memory
store), which is a test-double limitation, not an application-code defect;
MinIO volume persistence remains unproven here (F-03).

### 4. Two ➜ independent API instances share realtime events?

**Verified live, twice.** `scripts/verify-realtime-two-instances.mjs`
spawns two built API processes (ports 4101/4102, shared Redis): ticket
minted on B, task updated via A, B's SSE stream received
`TASK_STATUS_CHANGED`. Tickets are stored in Redis (`GETDEL` single-use),
events fan out via pattern subscription `worksphere:events:*` with
origin-instance dedupe. In-process fallback applies only when
`REDIS_URL` is unset.

### 5. Production SMTP — implemented or abstracted?

**Abstraction implemented and hardened; real provider NOT VERIFIED.**
`buildSmtpTransportOptions` provides host/port, implicit TLS (465 or
`MAIL_SECURE=1`), STARTTLS reject-unauthorized control, auth from runtime
env only, and connection/greeting/socket timeouts; unit-tested.
Delivery tracking/retry/dead-letter exist on `NotificationDelivery`.
Mailpit is the verified local provider. No production credentials exist in
this environment, so a real-provider send is unproven (F-05). Email
subject/body text is built inline in processors/routers — there are no
template files (F-07).

### 6. Tenant isolation across API / DB / storage / realtime?

- **API:** every org route goes through `requireOrganization` (active
  membership + ACTIVE org) plus per-resource project checks; cross-tenant
  ids return 404. Covered by integration tests and live 403/404 checks.
- **Database:** tenant FK/check constraints tested
  (`tenant-constraints.test.ts`); fresh-DB migrations verified.
- **Storage:** object keys are `org/project/task/uuid-name`; download/delete
  handlers re-check project access server-side; live cross-tenant (platform
  admin token, no membership) download → 404.
- **Realtime:** SSE requires a single-use ticket bound to (user, org);
  the router re-checks active membership on connect; Redis channels are
  per-organization and delivery is filtered by `event.organizationId`.
  Cross-org leakage across instances was reasoned from code but **not**
  live-tested with two organizations (F-10 test gap, low risk).

### 7. Assessment 07 vs the earlier single-instance limitation

The previous report marked 07 PASS while noting single-instance SSE. That
limitation is now **removed when `REDIS_URL` is set** (verified above).
Assessment 07 is reconciled as PASS for the local/Compose topology; a
hosted multi-instance run remains NOT VERIFIED (same external blocker as
Assessment 14).

### 8. All 15 assessments vs actual code/tests

See the status table below. Headline deltas vs the stale baseline report:
01 gained the platform console, 05 gained true streaming + benchmark,
07 gained Redis distribution, 12 counts grew (unit 11, integration 6,
Python 13, Playwright 4 committed).

### 9. Stale documentation / inaccurate PASS statuses

Confirmed (F-01, F-02, F-14): `FINAL_ACCEPTANCE_REPORT.md` predates Phase 2
work — its 01/05/07 rows, test counts, realtime description, and
implementation locations (web page moved into `(workspace)`) are outdated;
generated OpenAPI/Postman do not yet include the four `/platform/*`
operations; `docs/ARCHITECTURE.md` still carries the pre-Redis
"single-instance only" limitation sentence. No PASS was found to be
fabricated — the stale items understate, rather than overstate, delivery,
except the architecture limitation sentence which overstates a limitation
that no longer applies when Redis is configured.

### 10. Dependencies between incomplete features

See the dependency graph below. In short: hosted deployment unblocks
MinIO-runtime proof, real SMTP proof, hosted multi-instance proof, and
monitoring evidence; MinIO proof additionally depends on registry access
from the operator network; branch protection depends on repo-admin settings.

## Assessment-wise status (audited)

| #   | Assessment            | Status               | Basis                                                                       |
| --- | --------------------- | -------------------- | --------------------------------------------------------------------------- |
| 01  | UX skeleton           | PARTIAL              | Console + routes done; no per-role layouts or `(auth)` group (F-04)         |
| 02  | Express REST API      | PASS                 | Modular routers, validation, tenant middleware; integration green           |
| 03  | PostgreSQL schema     | PASS                 | 24 models/10 migrations; fresh-DB deploy verified                           |
| 04  | Auth & RBAC           | PASS                 | Rotation/revocation, org/project/platform roles; negative tests             |
| 05  | Python processing     | PASS with limitation | Streaming NDJSON/CSV + capped JSON + benchmark; F-09 CSV caveat             |
| 06  | FastAPI analytics     | PASS                 | Secret-auth compute, health/readiness, proxy verified live                  |
| 07  | Realtime & jobs       | PASS (local)         | Redis pub/sub + tickets verified across two processes; hosted NOT VERIFIED  |
| 08  | Integrations          | PARTIAL              | S3Mock-verified S3 path; MinIO runtime + real SMTP NOT VERIFIED (F-03/F-05) |
| 09  | Docker                | PASS                 | Plain `up --build` verified with final images                               |
| 10  | Git collaboration     | PARTIAL              | Templates/conventions added; no PRs opened, protection not applied (F-11)   |
| 11  | CI/CD                 | PASS*                | Runs #3/#4 success; *run #5 (`d82231b`) in progress at snapshot (F-08)      |
| 12  | Testing               | PASS                 | 11 unit + 6 integration + 13 Python + 4 Playwright, all passing locally     |
| 13  | Documentation         | PARTIAL              | Suites present; OpenAPI platform gap + stale report (F-01/F-02)             |
| 14  | Production deployment | PARTIAL              | Assets validated; no hosted run (external, F-06)                            |
| 15  | Resilience evidence   | PASS (local)         | Backup/restore + 6 drills + capstone; latency-variant note (F-13)           |

## Requirement-to-code mapping (abridged)

| Requirement                  | Code                                               | Test/evidence                                      | Status                             |
| ---------------------------- | -------------------------------------------------- | -------------------------------------------------- | ---------------------------------- |
| Platform gate                | `requirePlatformAdmin` (auth-middleware)           | platform-admin integration (401/403/200 lifecycle) | PASS                               |
| Org lifecycle audit          | `platform-router` PATCH + `auditLog.create`        | integration asserts audit row + actor              | PASS                               |
| Provisioning                 | `provision-platform-admin.ts` (env-only)           | exercised locally (admin created)                  | PASS                               |
| Settings rename (owner-only) | `settings-router.ts` PATCH                         | integration + live 403/400 checks                  | PASS                               |
| Audit read roles             | `settings-router.ts` GET audit-logs                | integration (member 403, auditor 200)              | PASS                               |
| Streaming NDJSON/CSV         | `_iter_body_lines`, `_ActivityProcessor`           | chunk-boundary pytest ×2; benchmark doc            | PASS                               |
| JSON size policy             | `_max_json_bytes` → 413                            | pytest oversized case                              | PASS                               |
| Overdue metric               | `_open_by_due_date` counter                        | pytest overdue case                                | PASS                               |
| SSE tickets                  | Redis `SET PX`/`GETDEL` + memory fallback          | two-instance script                                | PASS                               |
| SSE fan-out                  | Redis psubscribe `worksphere:events:*`             | two-instance script                                | PASS                               |
| S3 put/get/delete            | `S3AttachmentStorage` (ensureBucket)               | verify-s3-storage.mjs on S3Mock                    | PASS (mock) / NOT VERIFIED (MinIO) |
| SMTP TLS/timeouts            | `buildSmtpTransportOptions`                        | unit tests ×4                                      | PASS (sandbox)                     |
| Email retry/dead-letter      | `notification-processor`, queue attempts=3/backoff | integration processor tests                        | PASS                               |
| Route guards                 | `/platform` client guard + API 403                 | Playwright route-guards ×2                         | PASS                               |
| Deep links                   | `?view=` restore in Home                           | Playwright deep-link test                          | PASS                               |

## Findings

| ID   | Classification              | Priority      | Finding                                                                                                                                                                                                        |
| ---- | --------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F-01 | DOCUMENTATION INCONSISTENCY | P1            | `FINAL_ACCEPTANCE_REPORT.md` predates Phase 2 (01/05/07 rows, counts, realtime model, web path). Update after this audit's Phase 2 items are accepted.                                                         |
| F-02 | INCOMPLETE IMPLEMENTATION   | P1            | Generated OpenAPI/Postman lack `/platform/*` (documented 85 ops; code exposes 89). Add routes to `scripts/generate-openapi.mjs` and regenerate.                                                                |
| F-03 | NOT VERIFIED                | P1            | MinIO runtime unverified: image pulls fail (Hub removed; Quay 401 from this network). S3Mock restart-persistence failed (in-memory double). Application S3 code path itself verified against S3Mock.           |
| F-04 | INCOMPLETE IMPLEMENTATION   | P2            | No `(auth)` group and no per-role Next.js layouts; owner/PM/member/auditor share the workspace layout with component-level gating (backend remains authoritative).                                             |
| F-05 | NOT VERIFIED                | P1            | Production SMTP unverified — abstraction complete, Mailpit only; needs provider credentials + TLS cert chain from owner.                                                                                       |
| F-06 | NOT VERIFIED                | P0 (external) | Hosted HTTPS deployment, monitoring/alerts, and hosted multi-instance proof pending owner server/domain/secrets. Assets ready and validated locally.                                                           |
| F-07 | INCOMPLETE IMPLEMENTATION   | P2            | Email bodies are inline strings in processors/routers; no template files. Functionally sufficient, harder to localize/version.                                                                                 |
| F-08 | NOT VERIFIED                | P2            | CI run #5 (`d82231b`) in progress at audit snapshot; runs #3/#4 success recorded above.                                                                                                                        |
| F-09 | ACCEPTED LIMITATION         | P2            | Streaming CSV cannot parse quoted fields with embedded newlines (line-oriented by design; NDJSON recommended for such data). Documented in code + benchmark doc.                                               |
| F-10 | ACCEPTED LIMITATION         | P2            | Realtime `sinceId` replay semantics are per-instance sequences; cross-instance replay ordering/dedupe is best-effort (origin+id dedupe in bus). Live cross-org isolation across instances not directly tested. |
| F-11 | INCOMPLETE IMPLEMENTATION   | P2            | Git templates/conventions exist; zero PRs/issues exist and branch-protection rules are recommendations only (repo-admin action).                                                                               |
| F-12 | ACCEPTED LIMITATION         | P2            | Attachment upload buffers the file in API memory (`multer.memoryStorage`, 10 MB cap); JSON processing mode buffers up to its 10 MiB cap. Both bounded and documented.                                          |
| F-13 | DOCUMENTATION INCONSISTENCY | P2            | Drill #1 was executed as database _outage_, while PRD lists database _latency_; outage evidence is stronger but latency-specific symptoms (timeouts, pool behavior) are not recorded.                          |
| F-14 | DOCUMENTATION INCONSISTENCY | P2            | `docs/ARCHITECTURE.md` still states SSE is single-instance-only; superseded by Redis implementation (PHASE 2 commit `2d2f23b`).                                                                                |
| F-15 | INCOMPLETE IMPLEMENTATION   | P2            | No coverage-percentage report is generated in CI (PRD test plan mentions coverage/report evidence).                                                                                                            |

No CONFIRMED DEFECT was found in application code during this audit. The
only verified failure is the S3Mock restart-persistence behaviour (F-03),
which is a limitation of the test double/environment rather than the
application storage abstraction; MinIO persistence itself is NOT VERIFIED.

## Dependency graph

```mermaid
flowchart TD
  EXT1[Owner server + domain + secrets] --> HOST[Hosted HTTPS deployment - F-06]
  HOST --> M1[Hosted monitoring/alerts]
  HOST --> M2[Hosted multi-instance proof]
  REG[Docker registry access quay.io] --> MINIO[MinIO runtime proof - F-03]
  MINIO --> S3P[S3 restart persistence proof]
  CREDS[Production SMTP credentials] --> SMTP[Real email verification - F-05]
  ADMIN[Repository admin settings] --> PROT[Branch protection enforcement - F-11]
  CODE[Code: OpenAPI platform routes - F-02] --> DOCS[Report/docs refresh - F-01/F-14]
  LAYOUT[Role layouts / auth group - F-04] --> A01[Assessment 01 closure]
```

## Recommended implementation sequence

1. **Docs sync (no code risk):** add `/platform/*` routes to the OpenAPI
   generator, regenerate artifacts, fix the architecture limitation
   sentence, refresh `FINAL_ACCEPTANCE_REPORT.md`. _Acceptance:_ generator
   output lists 89 operations; format check passes; report statuses match
   this audit.
2. **Frontend structure (F-04):** extract an `(auth)` group for login/invite
   screens and per-role layout shells reusing the existing components.
   _Acceptance:_ builds pass; Playwright login/route-guard suites green;
   direct-URL checks for each role.
3. **Storage closure (F-03):** on a network that can pull
   `quay.io/minio/minio`, run `--profile s3`, rerun
   `scripts/verify-s3-storage.mjs` plus restart-persistence check.
   _Acceptance:_ upload/download/delete + restart download all pass against
   MinIO itself; otherwise record the blocker with pull logs.
4. **Email templates (F-07):** extract subject/body builders into a
   `notifications/email-templates.ts` with unit tests. _Acceptance:_
   byte-identical outputs for existing flows; tests green.
5. **Coverage (F-15):** add Vitest coverage (node) and pytest-cov (python)
   to CI artifacts. _Acceptance:_ coverage summaries attached to CI runs.
6. **Hosted run (F-06, owner-gated):** execute `docs/DEPLOYMENT.md` on the
   owner's host; record HTTPS URL, health checks, one backup/restore cycle,
   and monitoring screenshots. _Acceptance:_ public URLs + drill evidence.
7. **Repository settings (F-11, owner-gated):** enable recommended branch
   protection; open the first real PR for the changes above through the new
   template. _Acceptance:_ PR exists with CI checks and a genuine review
   trail (not fabricated).

## Risks

- **Registry drift:** MinIO's public image story is unstable (Hub removal,
  Quay auth); pinning a digest once pullable is advisable.
- **Lockfile platforms:** the committed lockfile was generated on Windows;
  Linux jobs currently compensate by installing the `lightningcss` Linux
  binary in CI/Docker. Regenerating on Linux prunes other platforms'
  optional binaries (observed) — keep the explicit install steps until a
  cross-platform lock strategy is chosen deliberately.
- **SPA concentration:** the workspace UI remains one very large client
  component (`(workspace)/page.tsx`); route-group work (F-04) should extract
  carefully behind the existing test suites.
