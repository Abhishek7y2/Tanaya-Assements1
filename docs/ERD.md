# Data model (ERD)

Source of truth: `services/api/prisma/schema.prisma` (24 models, 10 migrations).
Every tenant-owned row carries `organizationId`; project-owned rows also carry
`projectId`. Guiding rules: memberships gate access, writes are versioned for
optimistic concurrency, and async work is always persisted before it is queued.

```mermaid
erDiagram
  USER ||--o{ MEMBERSHIP : has
  ORGANIZATION ||--o{ MEMBERSHIP : contains
  ORGANIZATION ||--o{ TEAM : has
  TEAM ||--o{ TEAM_MEMBERSHIP : contains
  USER ||--o{ TEAM_MEMBERSHIP : joins
  ORGANIZATION ||--o{ INVITATION : sends
  USER ||--o{ INVITATION : accepts
  ORGANIZATION ||--o{ PROJECT : has
  USER ||--o{ PROJECT : creates
  PROJECT ||--o{ PROJECT_MEMBERSHIP : grants
  USER ||--o{ PROJECT_MEMBERSHIP : receives
  PROJECT ||--o{ MILESTONE : has
  PROJECT ||--o{ TASK : contains
  TASK ||--o{ TASK : subtasks
  USER ||--o{ TASK : assigned
  TASK ||--o{ COMMENT : receives
  USER ||--o{ COMMENT : writes
  COMMENT ||--o{ COMMENT_MENTION : tags
  COMMENT ||--o{ COMMENT_REACTION : gets
  TASK ||--o{ ATTACHMENT : has
  ORGANIZATION ||--o{ ACTIVITY_EVENT : records
  ORGANIZATION ||--o{ AUDIT_LOG : records
  USER ||--o{ NOTIFICATION : receives
  NOTIFICATION ||--o{ NOTIFICATION_DELIVERY : delivered_via
  ORGANIZATION ||--o{ WORKFLOW_RULE : defines
  WORKFLOW_RULE ||--o{ WORKFLOW_EXECUTION : runs
  ORGANIZATION ||--o{ WEBHOOK_ENDPOINT : registers
  WEBHOOK_ENDPOINT ||--o{ WEBHOOK_DELIVERY : attempts
  ORGANIZATION ||--o{ EXPORT_JOB : requests
  USER ||--o{ AUTH_SESSION : owns
```

## Model inventory

| Model                  | Purpose                                                                       |
| ---------------------- | ----------------------------------------------------------------------------- |
| `User`                 | Account (email, scrypt password hash, platform role)                          |
| `Organization`         | Tenant workspace (name, slug, status)                                         |
| `Membership`           | User ↔ organization, role (OWNER/PROJECT_MANAGER/TEAM_MEMBER/AUDITOR), status |
| `AuthSession`          | Rotating refresh-token sessions (hashed tokens, expiry, revocation)           |
| `Team`                 | Delivery team with optional lead and optimistic `version`                     |
| `TeamMembership`       | User ↔ team                                                                   |
| `Invitation`           | Email invitation with hashed token, role, expiry, accept tracking             |
| `Project`              | Project (status, dates, version)                                              |
| `ProjectMembership`    | User ↔ project with access role (MANAGER/MEMBER/VIEWER)                       |
| `Milestone`            | Project milestone (owner, dates, version)                                     |
| `Task`                 | Task/subtask (status, priority, assignee, dates, version)                     |
| `Comment`              | Threaded task comment (parent reply support)                                  |
| `CommentMention`       | User mentioned in a comment                                                   |
| `CommentReaction`      | Emoji reaction (unique per user per comment per emoji)                        |
| `Attachment`           | File metadata; bytes live in local volume or S3 storage                       |
| `ActivityEvent`        | User-visible activity feed entries                                            |
| `AuditLog`             | Security/compliance audit trail (actor, action, target, request id)           |
| `Notification`         | In-app notification for a recipient                                           |
| `NotificationDelivery` | Per-channel delivery attempt (in-app/email) with retry state                  |
| `WorkflowRule`         | Automation rule (event, conditions JSON, actions JSON, version)               |
| `WorkflowExecution`    | One rule evaluation with outcome (`WorkflowExecutionStatus`)                  |
| `WebhookEndpoint`      | Outbound webhook (URL, events, encrypted secret, enabled, version)            |
| `WebhookDelivery`      | One delivery attempt with status/signature metadata                           |
| `ExportJob`            | Async CSV/JSON export (type, format, filters, storage key, expiry)            |
