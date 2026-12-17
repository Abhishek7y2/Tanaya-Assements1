# 🚀 WorkSphere — Enterprise Multi-Tenant Project Management & Workflow Automation Platform

[![CI](https://img.shields.io/badge/CI-GitHub%20Actions%20(5%20Jobs)-2563EB?style=flat-square&logo=githubactions&logoColor=white)](.github/workflows/ci.yml)
[![Next.js](https://img.shields.io/badge/Frontend-Next.js%2016%20%7C%20React%2019-101D36?style=flat-square&logo=nextdotjs&logoColor=white)](apps/web)
[![Express](https://img.shields.io/badge/API-Node.js%20%7C%20Express%205%20%7C%20Prisma%206-1769FF?style=flat-square&logo=express&logoColor=white)](services/api)
[![FastAPI](https://img.shields.io/badge/Analytics-Python%203.12%20%7C%20FastAPI-10B981?style=flat-square&logo=fastapi&logoColor=white)](services/analytics)
[![PostgreSQL](https://img.shields.io/badge/Database-PostgreSQL%2017%20%7C%20Redis%207-0EA5E9?style=flat-square&logo=postgresql&logoColor=white)](docker-compose.yml)

**WorkSphere (`Workspace OS`)** is a production-structured, multi-tenant SaaS platform engineered across **15 mandatory assessments**. It enables independent organizations to plan projects, track tasks and subtasks, collaborate in real time, automate event-driven workflows, and compute delivery analytics—while enforcing strict **tenant isolation**, **server-side RBAC**, **optimistic concurrency**, and **idempotent background processing**.

---

## ✨ Key Engineering Highlights

- **Strict Multi-Tenant Isolation:** Every organization-owned query is scoped to verified membership (`requireOrganization`); cross-tenant resource IDs return `404` to prevent existence leaks.
- **Enterprise Authentication & 5-Role RBAC:** Short-lived JWT access tokens (kept in memory) + rotating, revocable `HttpOnly` refresh cookies (`AuthSession`), protecting `PLATFORM_ADMIN`, `OWNER`, `PROJECT_MANAGER`, `TEAM_MEMBER`, and read-only `AUDITOR`.
- **Optimistic Concurrency Control:** Mutable entities (`Task`, `Project`, `Milestone`, `Team`, `WorkflowRule`, `WebhookEndpoint`, `ExportJob`) carry a `version` integer; stale concurrent writes fail safely with `409 VERSION_CONFLICT`.
- **4 Dedicated BullMQ Background Workers:** Transactional durable job records in PostgreSQL paired with stable BullMQ job IDs for `notification-worker`, `workflow-worker`, `webhook-worker`, and `export-worker` with retry backoff and dead-letter handling.
- **Realtime Server-Sent Events (SSE):** Single-use 60-second tickets consumed via Redis `GETDEL` and broadcast across API instances over Redis Pub/Sub (`worksphere:events:*`).
- **Signed Outbound Webhooks & Storage:** Webhook secrets encrypted at rest with **AES-256-GCM** and deliveries signed with **HMAC-SHA256**; attachments & exports support local volume or S3-compatible object storage.
- **Bounded-Memory Streaming Python Analytics:** FastAPI computes delivery health, cycle time, workload, and overdue metrics (`POST /analytics/compute`) and streams NDJSON/CSV up to 1M records at flat ~0.03 MiB traced memory (`POST /process/task-activity`).

---

## 🏗️ System Architecture

```mermaid
flowchart LR
  Browser["Browser (Next.js 16 SPA :3001)"] -->|Bearer JWT + HttpOnly Refresh| API["Express 5 Business API (:4000)"]
  API -->|Tenant-Scoped Prisma Queries| Postgres[("PostgreSQL 17 (24 Models)")]
  API -->|BullMQ Jobs & GETDEL Tickets| Redis[("Redis 7 (Queues & Pub/Sub)")]
  API -->|Secret-Auth Compute| Analytics["Python FastAPI Analytics (:8000)"]
  Workers["4 BullMQ Workers (Notify / Workflow / Webhook / Export)"] --> Postgres
  Workers --> Redis
  Workers -->|SMTP| Mailpit["Mailpit / Production SMTP (:8025)"]
  Workers -->|HMAC-SHA256| External["External Webhook Receivers"]
  API -->|Attachments & Exports| Storage[("Local Volume / S3-Compatible")]
```

| Layer / Service | Directory | Technology Stack | Responsibility |
|---|---|---|---|
| **Web Application** | [`apps/web`](apps/web) | Next.js 16, React 19, TypeScript, Tailwind CSS v4 | 4-portal login, `?view=` deep-linked workspace SPA (16 views), Profile Drawer, `/platform` admin console |
| **Core Business API** | [`services/api`](services/api) | Node.js 22, Express 5, Prisma 6, TypeScript | `/api/v1` (89 operations), auth, RBAC, tenant isolation, transactions, SSE |
| **Background Workers** | [`services/api/src/workers`](services/api/src/workers) | BullMQ, ioredis, Nodemailer, AWS SDK S3 | Async notifications/emails, workflow execution, signed webhooks, CSV/JSON exports |
| **Analytics & Processing** | [`services/analytics`](services/analytics) | Python 3.12, FastAPI, Uvicorn | Analytics computation and streaming NDJSON/CSV/JSON task-activity processing |
| **Shared Contracts** | [`packages/shared`](packages/shared) | TypeScript | Shared workspace types and helpers |
| **Infrastructure & Ops** | [`infra`](infra) | Docker Compose, Nginx, Bash | Local stack, production Nginx HTTPS/SSE proxy, automated `pg_dump` backups |

---

## 🔐 Role-Based Access Control (RBAC) Matrix

| Role | Scope & Permissions |
|---|---|
| **`PLATFORM_ADMIN`** | Platform-level organization lifecycle management (`/platform`), suspend/reactivate tenants. |
| **`OWNER`** | Full organization control: settings, members, invitations, teams, projects, workflows, webhooks, analytics, audit logs. |
| **`PROJECT_MANAGER`** | Manage authorized projects, milestones, tasks, teams, workflows, webhooks, and view analytics. |
| **`TEAM_MEMBER`** | View authorized projects, manage assigned tasks/subtasks, comment, attach files, and receive notifications. |
| **`AUDITOR`** | Strict read-only access to audit logs, activity history, and analytics; all write mutations denied. |

---

## 📸 Application Visual Showcase & UI Gallery

### 1. Authentication, Multi-Portal Entry & Profile (`apps/web`)
| 4-Portal Role Selection (`/login`) | Role-Specific Sign-In Card |
| :---: | :---: |
| ![4-Portal Login Selection](screenshots/01-login-portals.png) | ![Owner Sign-In Card](screenshots/02-login-owner-signin.png) |

| Profile Drawer — Account Details | Profile Drawer — Edit Profile |
| :---: | :---: |
| ![Profile Drawer Details](screenshots/04-profile-drawer-details.png) | ![Profile Drawer Edit](screenshots/05-profile-drawer-edit.png) |

### 2. Executive Overview & Task Workflows
| Workspace Overview Dashboard | Create New Task Modal |
| :---: | :---: |
| ![Workspace Overview](screenshots/03-overview.png) | ![Create Task Modal](screenshots/06-create-task-modal.png) |

| Task Detail Workspace (Subtasks, Comments & Files) | My Work Execution Flowchart |
| :---: | :---: |
| ![Task Detail Modal](screenshots/07-task-detail-existing.png) | ![My Work](screenshots/09-my-work.png) |

### 3. Projects, Kanban Board, Calendar & Milestones
| Projects Portfolio & Delivery Pipeline | Kanban Task Board |
| :---: | :---: |
| ![Projects Portfolio](screenshots/08-projects.png) | ![Task Board](screenshots/10-task-board.png) |

| Task Calendar | Tasks List View |
| :---: | :---: |
| ![Calendar](screenshots/11-calendar.png) | ![Tasks List](screenshots/12-task-list.png) |

| Milestones Tracking |
| :---: |
| ![Milestones](screenshots/13-milestones.png) |

### 4. Teams, Members, Inbox & Automations
| Teams Directory | Organization Members & Invitations |
| :---: | :---: |
| ![Teams](screenshots/14-teams.png) | ![Members](screenshots/15-members.png) |

| Inbox & Notifications | Automations & Execution Flowchart |
| :---: | :---: |
| ![Inbox](screenshots/16-inbox-notifications.png) | ![Automations](screenshots/17-automations.png) |

### 5. Analytics, Integrations, Reports, Settings, Audit & Platform
| FastAPI Analytics & Delivery Rates | Signed Webhook Integrations Pipeline |
| :---: | :---: |
| ![Analytics](screenshots/18-analytics.png) | ![Integrations](screenshots/19-integrations.png) |

| Reports & Async Exports | Enterprise Organization Settings |
| :---: | :---: |
| ![Reports](screenshots/20-reports.png) | ![Settings](screenshots/21-settings.png) |

| Compliance Audit Log | Platform Admin Route Guard (`/platform`) |
| :---: | :---: |
| ![Audit Log](screenshots/22-audit-log.png) | ![Platform Route](screenshots/23-platform-route.png) |

---

## 🚀 Quick Start (Full Docker Stack)

### Prerequisites
- **Docker Desktop** (with WSL 2 enabled on Windows)
- **Node.js 20.9+** & **npm** (for local lint/test scripts)

### 1. Start All 10 Containers
```bash
docker compose up --build -d
```
This builds and starts: `postgres`, `redis`, `mailpit`, `analytics`, `api` (auto-applies Prisma migrations), `notification-worker`, `workflow-worker`, `webhook-worker`, `export-worker`, and `web`.

### 2. Seed Demo Workspace Data
```bash
docker compose exec -T -e SEED_USER_PASSWORD="WorkSphereDemoPass123!" api node services/api/dist/seed.js
```

### 3. Access Live Services
- **Web Application:** http://localhost:3001/login
- **Express Business API Readiness:** http://localhost:4000/api/v1/health/ready
- **FastAPI Analytics Swagger Docs:** http://localhost:8000/docs
- **Mailpit SMTP Sandbox UI:** http://localhost:8025

#### Seeded Demo Accounts (Password: `WorkSphereDemoPass123!`)
- **Owner:** `owner@tanaya.example`
- **Project Manager:** `pm@tanaya.example`
- **Team Member:** `member@tanaya.example`
- **Auditor (Read-only):** `auditor@tanaya.example`

---

## 🧪 Verification & Quality Commands

```bash
npm run format:check
npm run lint --workspace @worksphere/api
npm run lint --workspace web
npm test --workspace @worksphere/api
npm run test:integration --workspace @worksphere/api
python -m pytest -q services/analytics/tests
python -m ruff check services/analytics/src services/analytics/tests
npm run build --workspace @worksphere/api
npm run build --workspace web
```

---

## 📚 Documentation & Assessment Evidence Index

- **Acceptance Report (15 Assessments):** [`FINAL_ACCEPTANCE_REPORT.md`](FINAL_ACCEPTANCE_REPORT.md)
- **PRD & Project Plan:** [`docs/PRD_AND_PROJECT_PLAN.md`](docs/PRD_AND_PROJECT_PLAN.md)
- **System Architecture:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- **Database ERD & Model:** [`docs/ERD.md`](docs/ERD.md) · [`docs/DATABASE_MODEL.md`](docs/DATABASE_MODEL.md)
- **API Specs & Postman:** [`docs/openapi.yaml`](docs/openapi.yaml) · [`docs/openapi-analytics.json`](docs/openapi-analytics.json) · [`docs/postman/worksphere.postman_collection.json`](docs/postman/worksphere.postman_collection.json)
- **Incident Drills & Resilience:** [`docs/resilience/INCIDENT_DRILLS.md`](docs/resilience/INCIDENT_DRILLS.md)
- **Deployment & Runbook:** [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) · [`docs/RUNBOOK.md`](docs/RUNBOOK.md)
- **Assessment Evidence Tracker:** [`docs/assessments/evidence-index.md`](docs/assessments/evidence-index.md)
