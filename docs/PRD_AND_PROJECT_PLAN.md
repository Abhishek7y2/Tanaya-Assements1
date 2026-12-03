# WorkSphere — Product Requirements Document & Project Plan

**Document status:** Working baseline derived from the supplied assignment files  
**Product:** WorkSphere — Multi-Tenant Project Management & Workflow Automation Platform  
**Assessment scope:** 15 mandatory assessments; advanced level  
**Audience:** Learner, evaluator, and implementation team

## 1. Assignment analysis

The supplied folder contains three PDFs. The two files named `WorkSphere_Full_Project_PRD_and_15_Assessments...` are duplicate copies of the expanded PRD. `WorkSphere_Project_Assessment_Handbook12.pdf` is the learner brief. Together they specify one end-to-end product and 15 required, demonstrable engineering assessments.

This is **not just a project-management UI**. The submission must demonstrate a working, integrated, secure, tested, documented, containerized, and deployable system. Important evaluator priorities include tenant isolation, server-side authorization, data integrity, concurrency safety, retry/idempotency, incident handling, and evidence for each assessment. A critical security or data-integrity failure can still fail the project regardless of the total score.

The product name in the supplied assignment is **WorkSphere**. The assignment does not specify a visual brand, hosting provider, ORM, exact API paths, or all metric formulas; those choices must be documented and justified. Payment integration is conditional on including subscription plans.

## 2. Product overview

### Vision

Provide organizations with a secure workspace to plan projects, assign and track work, collaborate, automate routine workflows, and understand delivery health—while preventing one organization from accessing another organization's information.

### Goals

1. Support multiple organizations with strict, verifiable data separation.
2. Support project, milestone, task/subtask, collaboration, notification, workflow, and analytics needs.
3. Enforce role and resource permissions on the server for all five roles.
4. Preserve trustworthy records through validation, database constraints, transactions, audit history, and concurrency control.
5. Demonstrate production-oriented engineering through automated tests, CI/CD, deployment, observability, backups, and incident response.

### Out of scope unless the evaluator approves an extension

- A production billing system; use a sandbox payment integration only if plans are included.
- Regulatory-compliance certification or use of real customer, financial, medical, or other sensitive data.
- Replacing the required Express business API with the frontend or the Python service.
- Treating a mock or stub as a completed production integration.

## 3. Users and permissions

| Role                   | Intended access                                                                                                                         |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Platform administrator | Explicitly authorized platform-level organization lifecycle and administration. Cross-tenant visibility must be intentional and tested. |
| Organization owner     | Own organization profile, teams, memberships, invitations, and organization projects.                                                   |
| Project manager        | Manage authorized projects, milestones, tasks, assignments, progress, and collaboration within the organization.                        |
| Team member            | View permitted work, update assigned work, and collaborate where allowed.                                                               |
| Auditor                | Read-only access to authorized records and audit history; no business-data mutations.                                                   |

**Authorization rule:** role checks are combined with active membership, tenant scope, and resource-level checks. The server is authoritative; hiding a UI control is never an authorization check.

## 4. Functional requirements

| ID    | Requirement                                                                                                                   |
| ----- | ----------------------------------------------------------------------------------------------------------------------------- |
| FR-01 | Every organization-owned read/write is scoped to a verified organization membership. Cross-tenant requests are denied.        |
| FR-02 | Users join organizations through explicit, status-bearing membership records with roles.                                      |
| FR-03 | Authorized owners can invite users; invitation status, expiry, acceptance, duplicates, and revocation are handled.            |
| FR-04 | Authorized users can create and manage projects, ownership, dates, status, milestones, and project membership.                |
| FR-05 | Authorized users can create tasks/subtasks, assign users, set priority/dates, and perform valid status transitions.           |
| FR-06 | Permitted users can comment on work and attach files; file metadata and storage references are tenant/resource scoped.        |
| FR-07 | Important business changes appear in a chronological activity history.                                                        |
| FR-08 | Supported project/task events can trigger configured workflow conditions/actions; executions are observable and retry-safe.   |
| FR-09 | Notifications and reminders run asynchronously, with duplicate prevention and a controlled failure/retry path.                |
| FR-10 | Authorized users can view project health, workload, cycle-time, overdue-work, and delivery analytics.                         |
| FR-11 | Important business, security, and administrative changes are recorded in append-oriented audit records.                       |
| FR-12 | Health/readiness, structured logs, request IDs, basic metrics, backups, restore checks, and safe recovery support operations. |

## 5. Key journeys

1. **Organization onboarding:** authorized operator creates/activates an organization → owner invitation is issued → owner accepts → membership is activated → organization workspace is available.
2. **Project execution:** owner/manager creates a project and milestones → creates and assigns tasks → members update work and collaborate → activity and notifications reflect the changes.
3. **Invitation:** owner invites a user → invitation is sent → user accepts → membership/role is activated → access remains limited to the organization.
4. **Task collaboration:** permitted member views a task → updates status or comments/attaches a file → authorized users receive the resulting activity/notification.
5. **Analytics review:** authorized user requests analytics → Express makes a controlled authenticated request to FastAPI → validated, defined results are displayed.
6. **Audit review:** auditor reads authorized audit/activity records without modifying business data.

## 6. Recommended technical baseline

The following are implementation recommendations where the assignment leaves a choice open; document any alternative and get evaluator approval when required.

| Layer             | Recommended choice / ownership                                                                                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web               | Next.js App Router, React, TypeScript, Tailwind CSS; role-aware accessible layouts.                                                                                                                  |
| Client data/forms | TanStack Query for server state; Zod for shared/request-form validation where practical.                                                                                                             |
| Business API      | Node.js + TypeScript + Express, versioned REST API, modular routes/controllers/services/repositories. Express owns business rules, authorization, and transaction orchestration.                     |
| Database          | PostgreSQL as the only authoritative business system of record; Prisma ORM and versioned migrations are a reasonable default.                                                                        |
| Authentication    | Short-lived access credential plus rotating, revocable refresh credential; store refresh-token hashes. Prefer secure, HttpOnly, SameSite cookies for browser sessions and document CSRF protections. |
| Python            | Separately deployable Python 3 + FastAPI + Pydantic analytics/processing service. It returns derived results and does not own duplicate business records.                                            |
| Queue/cache       | Redis + BullMQ for jobs, retries, and queue visibility; Redis is not the authoritative record store.                                                                                                 |
| Real time         | Authenticated WebSocket or SSE transport; authorize tenant/resource subscriptions and filter event payloads.                                                                                         |
| Tests             | Vitest/Jest, React Testing Library, Supertest, pytest/HTTPX, database integration tests, and Playwright.                                                                                             |
| Delivery          | GitHub, Docker/Compose, GitHub Actions, OpenAPI/Swagger, and Postman.                                                                                                                                |
| External services | Sandbox/test email, S3-compatible object storage, and a justified calendar or signed-webhook integration. Use runtime secrets, bounded timeouts/retries, signature verification, and idempotency.    |

### Service boundary

```text
Browser → Next.js UI → Express REST API → PostgreSQL (system of record)
                              ├── Redis/BullMQ → workers → email/object storage/webhooks
                              ├── authenticated analytics requests → FastAPI
                              └── authenticated real-time event delivery → authorized clients
```

The browser must not call FastAPI to bypass Express authorization. Express validates and authorizes user requests; FastAPI performs bounded analytics/processing. Avoid duplicating authoritative business data across services.

## 7. Data and API design requirements

### Core data domains

Users/identity; organizations; memberships and roles; teams; invitations; projects and project memberships; milestones; tasks and parent-child subtasks; comments; attachment metadata/object references; activity events; audit events; workflow definitions/executions; notifications/job and idempotency records; analytics request metadata where useful.

### Integrity and concurrency

- Add tenant ownership to every organization-owned resource and enforce it in repository queries and relationships. Consider composite foreign keys/unique constraints where they strengthen tenant consistency.
- Use foreign keys, unique/check constraints, appropriate deletion rules, and versioned migrations; test important constraints.
- Use transactions for changes that must succeed together, especially state changes plus activity/audit/outbox records.
- Use **optimistic concurrency** for task edits: maintain a version number (or equivalent), require the client's expected version, and return a conflict response (e.g. HTTP 409) for stale writes. Never silently overwrite.
- Persist activity/audit changes and notification/outbox intent consistently; make downstream processing idempotent so retries do not duplicate side effects.

### API conventions

- Versioned REST namespace (recommended: `/api/v1`).
- Consistent success/error envelope, safe error messages, request/correlation IDs, server-side validation, pagination/filter/sort where applicable.
- Document endpoint authentication/authorization, status codes, error schemas, rate limits, webhooks, and compatibility/versioning policy.
- Tenant identity comes from authenticated membership/context, not an unchecked client-supplied organization ID.

## 8. Analytics definitions to decide and document

The assignment requires these measures but does not mandate formulas. Choose stable definitions before implementation and test with known fixtures. A reasonable starting proposal:

- **Overdue work:** incomplete tasks whose due date is earlier than the reporting timestamp; report count and rate, defining treatment of missing due dates.
- **Workload:** open tasks grouped by assignee, optionally weighted by priority; state whether unassigned work is reported separately.
- **Cycle time:** elapsed time from task start/creation (choose and state one) to completion; report mean and median and exclude/reconcile incomplete tasks.
- **Project health:** documented score/status derived from overdue work, milestone slippage, and progress; publish the thresholds and missing-data behavior.
- **Delivery metrics:** explicitly define completed work within a selected period and the period/time-zone rules.

## 9. Cross-cutting quality and safety requirements

- **Security:** server-side authorization, least privilege, safe secrets, HTTPS in deployment, input validation, no sensitive data in logs, and negative tenant-boundary tests.
- **Reliability:** timeouts, bounded retries/backoff, duplicate-event handling, graceful shutdown, dependency-failure behavior, failed-job visibility, and controlled recovery.
- **Performance:** paginate large collections, index actual tenant-scoped access patterns, avoid N+1 queries, and process large exports incrementally with a benchmark.
- **Accessibility/usability:** responsive layout; semantic controls; keyboard support; visible validation; loading, empty, error, and populated states.
- **Maintainability:** clear modules, typed contracts, lint/format checks, migration discipline, documented configuration, and meaningful Git history.
- **Observability:** structured logs, correlation IDs, health/readiness separation, useful metrics, and actionable error reporting.
- **Responsible use:** synthetic data and sandbox integrations only; never commit secrets; clearly label mocks and known gaps.

## 10. Acceptance / definition of done

The assignment is complete only when all 15 assessments are independently demonstrable and the integrated system meets these checks:

- Main journeys work through UI → Express → PostgreSQL, and through FastAPI where analytics applies.
- Tenant isolation, all five roles, auditor read-only access, and resource authorization have automated API/database tests.
- Migrations create a fresh database; seed data is synthetic; constraints, transactions, activity/audit, and conflict handling are verified.
- Simultaneous stale task edits produce a detectable conflict or safe resolution, preserve the full activity history, and do not create duplicate notifications on retry.
- Jobs/webhooks are idempotent; duplicate delivery, worker restart, dependency failure, terminal failure, and recovery are demonstrable.
- Frontend, Node, Python, database, and end-to-end tests run in CI; critical tests are not skipped.
- Docker/Compose starts documented services; `.env.example` contains placeholders only.
- OpenAPI for both services, Postman collection, architecture/ER/data-flow diagrams, README, and runbooks match the implementation.
- Deployment evidence includes HTTPS, restricted database access, health/logging/monitoring, and a backup restore verification—not just a backup configuration.
- Every assessment has its required source, tests, documentation, and evidence; partial/mocked features are clearly marked.
- Learner can explain service ownership, an end-to-end journey, important trade-offs, limitations, and make a small change during review.

## 11. Delivery plan mapped to all 15 assessments

Work in small vertical slices. Start with an end-to-end thin slice early, while keeping the assessment evidence organized as work progresses. The handbook's order is a useful assessment order, but database, API, and auth work should be developed iteratively before connecting protected screens to real data.

| Phase                                  | Assessments        | Work and exit evidence                                                                                                                                                                                                                                                                                                 |
| -------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Discovery and repository foundation | Preparation        | Confirm repository/location, prerequisites, allowed services, hosting/evaluator constraints, and any deadline. Create requirement traceability and issue list; establish Git conventions, `.env.example`, baseline README, and a working local skeleton.                                                               |
| 1. User experience skeleton            | 01                 | Next.js shell; route groups and layouts for platform admin, owner, manager, member, and auditor; accessible reusable components; protected/unauthorized/loading/empty/error states; responsive screenshots and UI tests.                                                                                               |
| 2. Data, identity, and business core   | 02, 03, 04         | ERD and PostgreSQL migrations/constraints/seeds; Express API modules and OpenAPI skeleton; auth lifecycle, RBAC/resource policy, tenant-scoped repositories; org/team/invitation/project/milestone/task/comment/activity endpoints. Exit only with cross-tenant and permission tests plus concurrency design.          |
| 3. Processing and analytics            | 05, 06             | Streaming/chunked task-activity processor with CSV/JSON samples, malformed-row policy, tests and benchmark; separate authenticated FastAPI analytics API, documented formulas, health/readiness, pytest/HTTPX fixtures.                                                                                                |
| 4. Async behavior and integrations     | 07, 08             | Real-time events; Redis-backed retry-safe notification/reminder/analytics jobs; idempotency, dead-letter/recovery, restart tests; email, object storage, and calendar/webhook integration selected for the assessment; signed-webhook and duplicate-event tests.                                                       |
| 5. Reproducible engineering            | 09, 10, 11, 12, 13 | Dockerfiles/Compose and health checks; branch/PR/issue/review practices; GitHub Actions quality/security/test/build pipelines and deployment gates; test pyramid and Playwright journey tests; published OpenAPI/Postman and CI evidence. Quality checks should run continuously, not only at this phase.              |
| 6. Release and resilience              | 14, 15             | Deploy app/API/services; DNS/HTTPS/reverse proxy; restricted data services, runtime secrets, backup and restore verification, monitoring; architecture/data-flow diagrams; six controlled incident drills and RCA/regression tests. Demonstrate the capstone concurrent task update and duplicate notification replay. |
| 7. Submission and live review          | All                | Final requirement-to-evidence audit, fresh setup rehearsal, test/CI capture, demo recording, known limitations, repository/deployment links, and learner walkthrough rehearsal.                                                                                                                                        |

### Recommended first build slice

Implement one complete path before broadening scope: create a synthetic organization and owner → owner signs in → creates a project and task → assigns a member → member updates task with version checking → activity event is stored → one authorized client receives the update → notification job is processed once. This exposes architecture and security problems early and gives a reusable basis for the 15 assessments.

## 12. Test and evidence plan

For each requirement/assessment, track: **requirement ID → implementation location → automated test → manual/demo evidence → status/known limitation**. Use synthetic fixtures and capture reproducible commands/results.

Minimum test categories:

1. Unit tests for domain rules, validation, analytics formulas, and Python processing.
2. API tests for success, bad input, unauthenticated access, role denial, cross-tenant IDs, safe errors, and dependency failures.
3. Database tests for migrations, foreign keys, uniqueness, tenant ownership, transaction behavior, and optimistic concurrency.
4. Queue/webhook tests for duplicate events, retry, backoff, worker restart, terminal failure, signature rejection, and recovery.
5. Playwright critical journeys for onboarding, project/task flow, collaboration, analytics, and read-only auditor review.
6. Controlled incident drills: database latency, Redis outage, duplicate jobs, email provider failure, stale task update, and attempted cross-tenant access.

Expected final evidence: repository/meaningful commits; assessment READMEs; test output and coverage/report; ERD and architecture/data-flow diagrams; API specs and Postman collection; Docker/Compose and CI workflows; deployment URL/evidence; backup restore record; six incident reports; demo recording; explicit known limitations.

## 13. Main risks and mitigations

| Risk                                                                            | Mitigation                                                                                                                                                                 |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tenant data leak through an ID-based endpoint, export, file, or real-time event | Centralize tenant-scoped repository/policy helpers; derive tenant from verified membership; test every resource boundary, including attachments and subscriptions.         |
| Silent lost update                                                              | Version-based optimistic concurrency and explicit conflict response; concurrent-edit regression test and capstone demo.                                                    |
| Duplicate notifications on retry                                                | Stable idempotency key and unique persistence constraint; transaction/outbox pattern; replay test proves exactly-once side effect at the application boundary.             |
| Scope too large for available time                                              | Build a thin, integrated vertical slice; prioritize mandatory assessment acceptance criteria; label incomplete integrations honestly; do not skip security/data integrity. |
| Analytics results are ambiguous                                                 | Agree and document formulas, timestamps, missing-data behavior, and test fixtures before exposing dashboard metrics.                                                       |
| Provider or deployment access is unavailable                                    | Use documented sandbox/mock adapters only where permitted, label them clearly, and still test timeout/error behavior; confirm hosting requirements early.                  |
| Assessment evidence is forgotten                                                | Maintain a per-assessment evidence checklist and capture test/CI/demo artifacts as each phase completes.                                                                   |

## 14. Decisions to confirm before implementation

These details are not fixed in the supplied PDFs and should be confirmed or explicitly recorded as assumptions:

1. Which GitHub repository is the designated submission repository, and does it already contain code?
2. Is there a deadline, hosting requirement, or evaluator-approved technology restriction?
3. Which email, object-storage, calendar/webhook, and deployment providers are available for sandbox evidence?
4. Are subscription plans in scope? If not, omit payment integration and state why.
5. Does the learner prefer the recommended stack (Prisma, Zod, TanStack Query, BullMQ) or an approved alternative?

Until confirmed, keep these as documented decisions rather than silently assuming an external account, paid service, or production credential.
