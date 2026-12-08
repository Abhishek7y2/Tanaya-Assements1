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
- `GET /api/v1/auth/invitations/validate?token=...` — validate a public organization invitation token without creating a session.
- `POST /api/v1/auth/invitations/accept-authenticated` — accept an invitation as the signed-in user whose email matches the invitation.
- `POST /api/v1/auth/invitations/accept` — accept an invitation by creating a new user account and authenticated session.
- `GET /api/v1/organizations/:organizationId/members` — list organization memberships (owner/project manager/auditor).
- `PATCH /api/v1/organizations/:organizationId/members/:userId` — change organization role and/or membership status (owner/project manager; role changes are owner-only, self/last-owner changes are protected, suspend/remove revokes sessions).
- `GET /api/v1/organizations/:organizationId/invitations` — list invitations with lazy expiry (owner/project manager).
- `POST /api/v1/organizations/:organizationId/invitations` — create a 7-day invitation; the one-time token is returned only in this response (email delivery is not connected yet).
- `POST /api/v1/organizations/:organizationId/invitations/:invitationId/resend` — rotate and resend a pending/expired invitation.
- `DELETE /api/v1/organizations/:organizationId/invitations/:invitationId` — revoke a pending invitation.
- `GET /api/v1/organizations/:organizationId/teams` — list teams with leads/members for active organization members; managers also receive eligible members.
- `GET /api/v1/organizations/:organizationId/teams/:teamId` — read one team and eligible members for team administration.
- `POST /api/v1/organizations/:organizationId/teams` — create a team with optional lead/members (owner/project manager; lead is added automatically).
- `PATCH /api/v1/organizations/:organizationId/teams/:teamId` — edit team name/description/lead with `expectedVersion`; stale edits return `409 VERSION_CONFLICT`.
- `DELETE /api/v1/organizations/:organizationId/teams/:teamId` — delete a team and its memberships.
- `POST /api/v1/organizations/:organizationId/teams/:teamId/members` — add an active organization member to a team.
- `DELETE /api/v1/organizations/:organizationId/teams/:teamId/members/:userId` — remove a team member; removing the lead clears the lead.
- `GET /api/v1/organizations/:organizationId/projects` — project portfolio with owner, timeline and task progress; team members only receive projects they belong to.
- `GET /api/v1/organizations/:organizationId/dashboard` — access-scoped dashboard KPIs, project progress, task distribution and recent activity.
- `GET /api/v1/organizations/:organizationId/analytics?rangeDays=30` — authorized analytics computed by the FastAPI service from a scoped parent-task snapshot (owner/project manager/auditor). Returns `502 ANALYTICS_UNAVAILABLE` when the analytics service cannot be reached. See [`../../docs/ANALYTICS_DEFINITIONS.md`](../../docs/ANALYTICS_DEFINITIONS.md).
- `GET /api/v1/organizations/:organizationId/notifications` — list the signed-in user’s notifications, optionally `?unreadOnly=true`.
- `GET /api/v1/organizations/:organizationId/notifications/unread-count` — unread notification count for the signed-in user.
- `POST /api/v1/organizations/:organizationId/notifications/read-all` — mark all of the signed-in user’s notifications as read.
- `PATCH /api/v1/organizations/:organizationId/notifications/:notificationId/read` — mark one of the signed-in user’s notifications read/unread.
- `POST /api/v1/organizations/:organizationId/realtime-tickets` — mint a single-use 60-second SSE ticket for the signed-in organization member.
- `GET /api/v1/organizations/:organizationId/events?ticket=...` — subscribe to the organization realtime stream via Server-Sent Events. Supports `Last-Event-ID` replay from the in-process buffer (last 100 events per organization).
- `GET /api/v1/organizations/:organizationId/webhooks` — list outbound webhook endpoints without secrets (owner/project manager/auditor).
- `POST /api/v1/organizations/:organizationId/webhooks` — create a signed webhook endpoint; the signing secret is returned only once.
- `PATCH /api/v1/organizations/:organizationId/webhooks/:webhookId` — update endpoint fields/enabled state with `expectedVersion`.
- `DELETE /api/v1/organizations/:organizationId/webhooks/:webhookId` — delete a webhook endpoint and its deliveries.
- `POST /api/v1/organizations/:organizationId/webhooks/:webhookId/test` — queue a `WEBHOOK_TEST` delivery.
- `GET /api/v1/organizations/:organizationId/webhook-deliveries` — list recent webhook deliveries.
- `POST /api/v1/organizations/:organizationId/webhook-deliveries/:deliveryId/retry` — reset and queue a failed/dead/pending webhook delivery.
- `POST /api/v1/organizations/:organizationId/exports` — queue a scoped TASKS or ACTIVITY export as CSV/JSON with optional project/status/assignee/date filters.
- `GET /api/v1/organizations/:organizationId/exports` — list export jobs (administrators/auditors see all organization jobs; team members see their own).
- `GET /api/v1/organizations/:organizationId/exports/:exportId` — read one export job.
- `GET /api/v1/organizations/:organizationId/exports/:exportId/download` — download a completed export file.
- `DELETE /api/v1/organizations/:organizationId/exports/:exportId` — delete an export job and its stored file.
- `GET /api/v1/organizations/:organizationId/workflows` — list workflow rules (owner/project manager/auditor).
- `POST /api/v1/organizations/:organizationId/workflows` — create a workflow rule with conditions and validated notify/assign/set-priority/set-status actions (owner/project manager).
- `PATCH /api/v1/organizations/:organizationId/workflows/:workflowId` — edit a rule with `expectedVersion`; stale edits return `409 VERSION_CONFLICT`.
- `DELETE /api/v1/organizations/:organizationId/workflows/:workflowId` — delete a workflow rule and its executions.
- `GET /api/v1/organizations/:organizationId/workflow-executions` — list recent workflow executions with attempts/results/errors.
- `GET /api/v1/organizations/:organizationId/workflow-executions/:executionId` — read one workflow execution.
- `POST /api/v1/organizations/:organizationId/workflow-executions/:executionId/retry` — reset and queue a failed/dead/pending execution for retry.
- `GET /api/v1/organizations/:organizationId/tasks` — the authenticated user’s assigned tasks in projects they can access, with update permissions and due-date summary.
- `POST /api/v1/organizations/:organizationId/projects` — create a project with optional description/start/due dates (OWNER or PROJECT_MANAGER only).
- `PATCH /api/v1/organizations/:organizationId/projects/:projectId` — edit project name, description, status, or dates with `expectedVersion` (organization owner/project manager or project manager only); stale edits return `409 VERSION_CONFLICT`.
- `GET /api/v1/organizations/:organizationId/projects/:projectId/memberships` — list project memberships and eligible active organization members for project-authorized readers, including whether the caller can manage members.
- `POST /api/v1/organizations/:organizationId/projects/:projectId/members` — add an active organization member to a project (project administrators only).
- `PATCH /api/v1/organizations/:organizationId/projects/:projectId/members/:userId` — change a project member’s access role (administrators only; users cannot change their own role).
- `DELETE /api/v1/organizations/:organizationId/projects/:projectId/members/:userId` — remove a project member (administrators only; users cannot remove themselves).
- `GET /api/v1/organizations/:organizationId/projects/:projectId/milestones` — list project milestones with owner, dates, linked-task counts, and the caller’s update permission.
- `POST /api/v1/organizations/:organizationId/projects/:projectId/milestones` — create a milestone for users with project write access; owner must be an active project member and due date must be on or after start date.
- `PATCH /api/v1/organizations/:organizationId/projects/:projectId/milestones/:milestoneId` — edit milestone fields with `expectedVersion`; validates owner/dates and returns `409 VERSION_CONFLICT` for stale edits.
- `DELETE /api/v1/organizations/:organizationId/projects/:projectId/milestones/:milestoneId` — delete an unlinked milestone; milestones with linked tasks return `409 MILESTONE_IN_USE`.
- `GET /api/v1/organizations/:organizationId/projects/:projectId/tasks` — list project tasks for organization/project-authorized users, including project metadata and the caller’s update permission for each task.
- `GET /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId` — read task metadata, assignee, subtasks, counts, and recent task activity for project-authorized users.
- `PATCH /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId` — edit task fields with an `expectedVersion`; validates dates and active project-member assignees, records changes transactionally, and returns `409 VERSION_CONFLICT` for stale edits. Project scope is fixed.
- `POST /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/subtasks` — create a one-level subtask under a parent task, optionally assigned to an active project member; records activity for both tasks.
- `PATCH /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/subtasks/:subtaskId/status` — mark a subtask `TODO` or `DONE` with `expectedVersion`; stale updates return `409 VERSION_CONFLICT`.
- `GET /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/comments` — list threaded task comments for project-authorized readers, including replies, structured mentions, reaction summaries, and per-comment edit/delete permissions.
- `POST /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/comments` — add a comment or one-level reply for users with project write access; optional `parentId` and `mentionUserIds` must reference a top-level comment on the same task and active project members. Records a `COMMENT_ADDED` activity event.
- `PATCH /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/comments/:commentId` — edit a comment body; only its author (with project write access) may edit it. Mentions are immutable.
- `DELETE /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/comments/:commentId` — delete a comment (and its replies) as its author or a comment moderator (organization owner/project manager or project manager).
- `PUT /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/comments/:commentId/reactions` — add one supported reaction (`👍`, `❤️`, `🎉`, `👀`) idempotently for users with project write access.
- `DELETE /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/comments/:commentId/reactions` — remove the caller’s reaction; returns the updated reaction summary.
- `GET /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/attachments` — list attachment metadata for project-authorized readers, including per-file delete permission.
- `POST /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/attachments` — upload one file (`multipart/form-data`, field `file`) for users with project write access; PDF/ZIP/images/CSV/plain text up to 10 MB. Records an `ATTACHMENT_ADDED` activity event.
- `GET /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/attachments/:attachmentId/download` — download an attachment for project-authorized readers; add `?inline=1` to preview supported PDF/image/text files inline.
- `DELETE /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/attachments/:attachmentId` — delete an attachment as its uploader or a moderator; removes stored bytes and metadata.
- `GET /api/v1/organizations/:organizationId/projects/:projectId/members` — list active project members available for task assignment.
- `POST /api/v1/organizations/:organizationId/projects/:projectId/tasks` — create a task for a project contributor or manager, including description, project-member assignee, status, priority, and optional start/due dates.
- `PATCH /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/status` — update task status with `expectedVersion`; stale updates return `409 VERSION_CONFLICT`.
- `PATCH /api/v1/organizations/:organizationId/projects/:projectId/tasks/:taskId/due-date` — update or clear a task due date (`YYYY-MM-DD` or `null`) with `expectedVersion`; records activity and rejects stale updates.
- `PATCH /api/v1/organizations/:organizationId/projects/:projectId/tasks/bulk-status` — atomically update 1–100 project tasks, each with an `expectedVersion`; stale updates roll back the entire batch and return `409 VERSION_CONFLICT`.
- Unknown paths return a safe `NOT_FOUND` response with a request ID.

## Attachment storage

Attachments default to the local filesystem provider (`ATTACHMENT_STORAGE_DRIVER=local`, rooted at `ATTACHMENT_STORAGE_ROOT` or `services/api/storage/attachments`). For the S3-compatible sandbox, start the `minio` Compose service and set `ATTACHMENT_STORAGE_DRIVER=s3` with `ATTACHMENT_S3_ENDPOINT`, `ATTACHMENT_S3_REGION`, `ATTACHMENT_S3_BUCKET`, and credentials. The API creates the bucket when needed and streams downloads through its own authorization checks; object keys are never exposed to clients.

## Database

The Prisma schema and initial migration are under `prisma/`. Tenant ownership is included in resource relations, including composite foreign keys for project/task/milestone and assignee relationships. Read [`../../docs/DATABASE_MODEL.md`](../../docs/DATABASE_MODEL.md) for the ER overview and integrity choices.

Copy `.env.example` to `.env` in this service directory and ensure local PostgreSQL is running before applying migrations:

```bash
npm run db:validate --workspace @worksphere/api
npm run db:deploy --workspace @worksphere/api
npm run db:generate --workspace @worksphere/api
```

Set `AUTH_ACCESS_TOKEN_SECRET` to a private random value of at least 32 bytes before running the API. For example, generate one locally with `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"`; do not use the integration-test fallback in a deployed environment. Access tokens are short-lived HMAC-signed bearer tokens; refresh tokens are random, rotated per use, stored only as digests in PostgreSQL, and sent in a SameSite=Strict HttpOnly cookie (Secure in production). Login is rate limited, credential errors are generic, and auth mutations check the configured web origin. Logout revokes the database session, so existing access tokens stop working immediately.

There is no standalone public signup endpoint; new users join through an organization invitation (`/auth/invitations/accept`). For a local demo, create the synthetic owner/member accounts with the seed script, then log in with the shared `SEED_USER_PASSWORD`.

Use a separate `worksphere_test` database for integration tests. The seed script creates synthetic users, a workspace, team, project, milestone, and task; set a strong local `SEED_USER_PASSWORD` first, then run `npm run db:seed --workspace @worksphere/api`.

```bash
npm run test:integration --workspace @worksphere/api
```

## Run and verify

From the repository root:

```bash
npm run dev --workspace @worksphere/api
npm run worker:notifications --workspace @worksphere/api
npm run worker:workflows --workspace @worksphere/api
npm run worker:webhooks --workspace @worksphere/api
npm run worker:exports --workspace @worksphere/api
npm run build --workspace @worksphere/api
npm test --workspace @worksphere/api
```

Notifications are persisted with idempotency keys before enqueueing. If Redis is unavailable, deliveries remain `PENDING` in PostgreSQL and are enqueued again when the notification worker starts.

The service listens on port `4000` by default. Task support is partial: task listing/creation/editing, status changes, one-level subtasks, threaded task comments with mentions and reactions, and attachments are implemented, with transactional activity events and optimistic concurrency. Broader subtask editing and email delivery for invitations remain to be implemented. See [`../../docs/PRD_AND_PROJECT_PLAN.md`](../../docs/PRD_AND_PROJECT_PLAN.md) for the required acceptance criteria.
