# WorkSphere Business API

Node.js/Express API. This service owns core business commands, server-side authorization, tenant-scoped access, and transactional orchestration.

## Current routes

- `GET /api/v1/health/live` — process liveness check.
- `GET /api/v1/health/ready` — PostgreSQL readiness check.
- `POST /api/v1/auth/login` — email/password login; returns a 15-minute access token and sets a rotated, HTTP-only refresh cookie.
- `POST /api/v1/auth/refresh` — rotates the refresh token and issues a new access token.
- `POST /api/v1/auth/logout` — revokes the session and clears its cookie.
- `GET /api/v1/auth/me` — current authenticated user.
- `GET /api/v1/auth/organizations` — active organization memberships for the current user.
- `GET /api/v1/organizations/:organizationId/projects` — project portfolio with owner, timeline and task progress; team members only receive projects they belong to.
- `GET /api/v1/organizations/:organizationId/dashboard` — access-scoped dashboard KPIs, project progress, task distribution and recent activity.
- `GET /api/v1/organizations/:organizationId/tasks` — the authenticated user’s assigned tasks in projects they can access, with update permissions and due-date summary.
- `POST /api/v1/organizations/:organizationId/projects` — create a project with optional description/start/due dates (OWNER or PROJECT_MANAGER only).
- `GET /api/v1/organizations/:organizationId/projects/:projectId/tasks` — list project tasks for organization/project-authorized users, including project metadata and the caller’s update permission for each task.
- `GET /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId` — read task metadata, assignee, subtasks, counts, and recent task activity for project-authorized users.
- `PATCH /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId` — edit task fields with an `expectedVersion`; validates dates and active project-member assignees, records changes transactionally, and returns `409 VERSION_CONFLICT` for stale edits. Project scope is fixed.
- `POST /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/subtasks` — create a one-level subtask under a parent task, optionally assigned to an active project member; records activity for both tasks.
- `PATCH /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/subtasks/:subtaskId/status` — mark a subtask `TODO` or `DONE` with `expectedVersion`; stale updates return `409 VERSION_CONFLICT`.
- `GET /api/v1/organizations/:organizationId/projects/:projectId/members` — list active project members available for task assignment.
- `POST /api/v1/organizations/:organizationId/projects/:projectId/tasks` — create a task for a project contributor or manager, including description, project-member assignee, status, priority, and optional start/due dates.
- `PATCH /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/status` — update task status with `expectedVersion`; stale updates return `409 VERSION_CONFLICT`.
- `PATCH /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/due-date` — update or clear a task due date (`YYYY-MM-DD` or `null`) with `expectedVersion`; records activity and rejects stale updates.
- `PATCH /api/v1/organizations/:organizationId/projects/:projectId/tasks/bulk-status` — atomically update 1–100 project tasks, each with an `expectedVersion`; stale updates roll back the entire batch and return `409 VERSION_CONFLICT`.
- Unknown paths return a safe `NOT_FOUND` response with a request ID.

## Database

The Prisma schema and initial migration are under `prisma/`. Tenant ownership is included in resource relations, including composite foreign keys for project/task/milestone and assignee relationships. Read [`../../docs/DATABASE_MODEL.md`](../../docs/DATABASE_MODEL.md) for the ER overview and integrity choices.

Copy `.env.example` to `.env` in this service directory and ensure local PostgreSQL is running before applying migrations:

```bash
npm run db:validate --workspace @worksphere/api
npm run db:deploy --workspace @worksphere/api
npm run db:generate --workspace @worksphere/api
```

Set `AUTH_ACCESS_TOKEN_SECRET` to a private random value of at least 32 bytes before running the API. For example, generate one locally with `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"`; do not use the integration-test fallback in a deployed environment. Access tokens are short-lived HMAC-signed bearer tokens; refresh tokens are random, rotated per use, stored only as digests in PostgreSQL, and sent in a SameSite=Strict HttpOnly cookie (Secure in production). Login is rate limited, credential errors are generic, and auth mutations check the configured web origin. Logout revokes the database session, so existing access tokens stop working immediately.

There is no public signup endpoint yet. For a local demo, create the synthetic owner/member accounts with the seed script, then log in with the shared `SEED_USER_PASSWORD`.

Use a separate `worksphere_test` database for integration tests. The seed script creates synthetic users, a workspace, team, project, milestone, and task; set a strong local `SEED_USER_PASSWORD` first, then run `npm run db:seed --workspace @worksphere/api`.

```bash
npm run test:integration --workspace @worksphere/api
```

## Run and verify

From the repository root:

```bash
npm run dev --workspace @worksphere/api
npm run build --workspace @worksphere/api
npm test --workspace @worksphere/api
```

The service listens on port `4000` by default. Task support is partial: task listing/creation/editing, status changes, and one-level subtasks are implemented, with transactional activity events and optimistic concurrency. Comments, attachments, broader subtask editing, milestones, membership-management, and invitation APIs remain to be implemented. See [`../../docs/PRD_AND_PROJECT_PLAN.md`](../../docs/PRD_AND_PROJECT_PLAN.md) for the required acceptance criteria.
