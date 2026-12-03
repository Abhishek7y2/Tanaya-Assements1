# WorkSphere database model

PostgreSQL is the authoritative store. The Prisma schema lives at [`../services/api/prisma/schema.prisma`](../services/api/prisma/schema.prisma); the first versioned migration is in `services/api/prisma/migrations/`.

## Tenant boundary strategy

- Every tenant-owned business row carries `organizationId`.
- Tenant-scoped resources expose composite unique keys such as `(id, organizationId)`.
- Foreign keys include `organizationId` for project → milestone/task, task → project/milestone/parent/assignee, membership → team/project, and task → comment/attachment/activity references. This prevents many cross-organization relationships at the database layer, even if an API check is accidentally omitted.
- API reads and writes must still authorize the caller and include the verified organization scope; composite constraints do not replace request authorization.
- Platform-level audit records may have a nullable organization reference. Audit records are append-only by application policy; an immutable database trigger can be added when the audit write path is implemented.

## Main relationships

```mermaid
erDiagram
  USER ||--o{ MEMBERSHIP : joins
  ORGANIZATION ||--o{ MEMBERSHIP : contains
  ORGANIZATION ||--o{ TEAM : owns
  MEMBERSHIP ||--o{ TEAM_MEMBERSHIP : participates
  TEAM ||--o{ TEAM_MEMBERSHIP : includes
  ORGANIZATION ||--o{ PROJECT : owns
  PROJECT ||--o{ PROJECT_MEMBERSHIP : grants
  MEMBERSHIP ||--o{ PROJECT_MEMBERSHIP : participates
  PROJECT ||--o{ MILESTONE : contains
  PROJECT ||--o{ TASK : contains
  MILESTONE o|--o{ TASK : groups
  TASK o|--o{ TASK : parent_of
  MEMBERSHIP o|--o{ TASK : assigned
  TASK ||--o{ COMMENT : has
  TASK ||--o{ ATTACHMENT : has
  ORGANIZATION ||--o{ ACTIVITY_EVENT : records
  ORGANIZATION o|--o{ AUDIT_LOG : scopes
  ORGANIZATION ||--o{ WORKFLOW_RULE : configures
```

## Integrity and query decisions

- Membership is unique per `(userId, organizationId)`; membership has an explicit role and status.
- Invitations are indexed by `(organizationId, email, status)` and by `(status, expiresAt)`; duplicate-active-invite handling belongs in a transaction because status/expiry rules are business logic.
- Tasks have optional `startDate`/`dueDate` values and a monotonically increasing `version` for optimistic concurrency. Updates must compare the expected version and return a conflict on stale writes; update and activity/outbox creation belong in one transaction.
- Task indexes cover common tenant-scoped status/due-date, assignee/status, project/position, and parent lookups. Project, milestone, comments, attachments, events, and audits have tenant/time/status indexes.
- Comments and attachments keep their organization ID and have composite foreign keys to the task to prevent cross-tenant attachment.
- Schema does not decide application retention, soft deletion, or organization lifecycle behavior. Those are explicit domain/API policies.

## Migration note

The initial migration is generated from Prisma and then checked into source. Custom SQL constraints added to a migration must be documented and covered by database integration tests. Never edit a migration already applied to a shared environment; create a subsequent migration instead.
