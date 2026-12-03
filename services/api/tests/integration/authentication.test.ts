import { randomUUID } from "node:crypto";
import {
  MembershipStatus,
  OrganizationRole,
  ProjectAccessRole,
  PrismaClient,
} from "@prisma/client";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../../src/app.js";
import { hashPassword } from "../../src/security/password.js";
import { verifyAccessToken } from "../../src/security/tokens.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl)
  throw new Error("TEST_DATABASE_URL is required for auth integration tests.");

const prisma = new PrismaClient({
  datasources: { db: { url: testDatabaseUrl } },
});

function refreshCookie(response: request.Response): string {
  const headers = response.headers["set-cookie"];
  const cookie = Array.isArray(headers) ? headers[0] : headers;
  if (!cookie)
    throw new Error("Expected a refresh cookie in the auth response.");
  return cookie.split(";")[0] ?? "";
}

describe("authentication and organization authorization", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("rotates refresh tokens, revokes logout sessions, and enforces tenant roles", async () => {
    const suffix = randomUUID();
    const password = "integration-only-password-2026";
    const passwordHash = await hashPassword(password);
    const orgA = await prisma.organization.create({
      data: {
        name: `Auth Tenant A ${suffix}`,
        slug: `auth-tenant-a-${suffix}`,
      },
    });
    const orgB = await prisma.organization.create({
      data: {
        name: `Auth Tenant B ${suffix}`,
        slug: `auth-tenant-b-${suffix}`,
      },
    });
    const owner = await prisma.user.create({
      data: {
        email: `owner-${suffix}@example.test`,
        name: "Test Owner",
        passwordHash,
      },
    });
    const member = await prisma.user.create({
      data: {
        email: `member-${suffix}@example.test`,
        name: "Test Member",
        passwordHash,
      },
    });

    try {
      await prisma.membership.createMany({
        data: [
          {
            organizationId: orgA.id,
            userId: owner.id,
            role: OrganizationRole.OWNER,
            status: MembershipStatus.ACTIVE,
          },
          {
            organizationId: orgA.id,
            userId: member.id,
            role: OrganizationRole.TEAM_MEMBER,
            status: MembershipStatus.ACTIVE,
          },
        ],
      });

      const unauthenticated = await request(app).get("/api/v1/auth/me");
      expect(unauthenticated.status).toBe(401);

      const invalidOrigin = await request(app)
        .post("/api/v1/auth/login")
        .set("origin", "https://attacker.example")
        .send({ email: owner.email, password });
      expect(invalidOrigin.status).toBe(403);

      const invalidLogin = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: owner.email, password: "incorrect-password" });
      expect(invalidLogin.status).toBe(401);

      const login = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: owner.email.toUpperCase(), password });
      expect(login.status).toBe(200);
      expect(login.body.data.user).toMatchObject({
        id: owner.id,
        email: owner.email,
      });
      expect(login.headers["set-cookie"][0]).toContain("HttpOnly");
      expect(login.headers["set-cookie"][0]).toContain("SameSite=Strict");
      const accessToken = login.body.data.accessToken as string;
      const firstCookie = refreshCookie(login);

      const whoAmI = await request(app)
        .get("/api/v1/auth/me")
        .set("authorization", `Bearer ${accessToken}`);
      expect(whoAmI.status).toBe(200);
      expect(whoAmI.body.data.user.id).toBe(owner.id);

      const organizations = await request(app)
        .get("/api/v1/auth/organizations")
        .set("authorization", `Bearer ${accessToken}`);
      expect(organizations.status).toBe(200);
      expect(organizations.body.data.organizations).toContainEqual(
        expect.objectContaining({ id: orgA.id, role: "OWNER" }),
      );

      const rotated = await request(app)
        .post("/api/v1/auth/refresh")
        .set("cookie", firstCookie);
      expect(rotated.status).toBe(200);
      const secondCookie = refreshCookie(rotated);
      expect(secondCookie).not.toBe(firstCookie);

      const reusedRefresh = await request(app)
        .post("/api/v1/auth/refresh")
        .set("cookie", firstCookie);
      expect(reusedRefresh.status).toBe(401);

      const memberLogin = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: member.email, password });
      expect(memberLogin.status).toBe(200);
      const memberAccessToken = memberLogin.body.data.accessToken as string;

      const createDenied = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/projects`)
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ name: "Unauthorized project" });
      expect(createDenied.status).toBe(403);

      const projectCreated = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/projects`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          name: "Tenant-owned project",
          description: "Created through authenticated API",
          startDate: "2026-12-04",
          dueDate: "2026-12-18",
        });
      expect(projectCreated.status).toBe(201);
      expect(projectCreated.body.data.project).toMatchObject({
        startDate: "2026-12-04T00:00:00.000Z",
        dueDate: "2026-12-18T00:00:00.000Z",
      });
      const projectId = projectCreated.body.data.project.id as string;

      await prisma.projectMembership.create({
        data: {
          organizationId: orgA.id,
          projectId,
          userId: member.id,
          accessRole: ProjectAccessRole.CONTRIBUTOR,
        },
      });

      const projectMembers = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/projects/${projectId}/members`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(projectMembers.status).toBe(200);
      expect(projectMembers.body.data.members).toContainEqual(
        expect.objectContaining({
          id: member.id,
          name: "Test Member",
          accessRole: "CONTRIBUTOR",
        }),
      );

      const invalidTaskDates = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          title: "Invalid task dates",
          startDate: "2026-12-21",
          dueDate: "2026-12-20",
        });
      expect(invalidTaskDates.status).toBe(400);

      const taskCreated = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          title: "Ship task workflow",
          description: "Prepare and validate the release workflow.",
          priority: "HIGH",
          status: "IN_PROGRESS",
          startDate: "2026-12-05",
          dueDate: "2026-12-20",
          assigneeId: member.id,
        });
      expect(taskCreated.status).toBe(201);
      const taskId = taskCreated.body.data.task.id as string;
      expect(taskCreated.body.data.task).toMatchObject({
        title: "Ship task workflow",
        description: "Prepare and validate the release workflow.",
        status: "IN_PROGRESS",
        priority: "HIGH",
        startDate: "2026-12-05T00:00:00.000Z",
        dueDate: "2026-12-20T00:00:00.000Z",
        version: 1,
      });
      expect(taskCreated.body.data.task.assignee).toMatchObject({
        id: member.id,
        name: "Test Member",
      });

      const memberTasks = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(memberTasks.status).toBe(200);
      expect(memberTasks.body.data.tasks).toContainEqual(
        expect.objectContaining({
          id: taskId,
          title: "Ship task workflow",
          canUpdate: true,
        }),
      );

      const projectTasks = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(projectTasks.status).toBe(200);
      expect(projectTasks.body.data.tasks).toContainEqual(
        expect.objectContaining({
          id: taskId,
          project: { id: projectId, name: "Tenant-owned project" },
          canUpdate: true,
        }),
      );

      const taskUpdated = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/status`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ status: "IN_PROGRESS", expectedVersion: 1 });
      expect(taskUpdated.status).toBe(200);
      expect(taskUpdated.body.data.task).toMatchObject({
        status: "IN_PROGRESS",
        version: 2,
      });

      const staleTaskUpdate = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/status`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ status: "DONE", expectedVersion: 1 });
      expect(staleTaskUpdate.status).toBe(409);
      expect(staleTaskUpdate.body.error).toMatchObject({
        code: "VERSION_CONFLICT",
        currentVersion: 2,
      });

      const staleBulkUpdate = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/bulk-status`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({
          status: "BLOCKED",
          tasks: [{ id: taskId, expectedVersion: 1 }],
        });
      expect(staleBulkUpdate.status).toBe(409);

      const bulkTaskUpdate = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/bulk-status`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({
          status: "BLOCKED",
          tasks: [{ id: taskId, expectedVersion: 2 }],
        });
      expect(bulkTaskUpdate.status).toBe(200);
      expect(bulkTaskUpdate.body.data.updatedCount).toBe(1);

      const completedTask = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/status`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ status: "DONE", expectedVersion: 3 });
      expect(completedTask.status).toBe(200);
      expect(completedTask.body.data.task.version).toBe(4);
      expect(completedTask.body.data.task.completedAt).toBeTruthy();

      const invalidDueDate = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/due-date`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ dueDate: "2026-02-31", expectedVersion: 4 });
      expect(invalidDueDate.status).toBe(400);

      const crossTenantReschedule = await request(app)
        .patch(
          `/api/v1/organizations/${orgB.id}/projects/${projectId}/tasks/${taskId}/due-date`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ dueDate: "2026-12-20", expectedVersion: 4 });
      expect(crossTenantReschedule.status).toBe(404);

      const taskRescheduled = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/due-date`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ dueDate: "2026-12-20", expectedVersion: 4 });
      expect(taskRescheduled.status).toBe(200);
      expect(taskRescheduled.body.data.task).toMatchObject({
        dueDate: "2026-12-20T00:00:00.000Z",
        version: 5,
      });

      const staleReschedule = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/due-date`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ dueDate: null, expectedVersion: 4 });
      expect(staleReschedule.status).toBe(409);

      const dueDateCleared = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/due-date`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ dueDate: null, expectedVersion: 5 });
      expect(dueDateCleared.status).toBe(200);
      expect(dueDateCleared.body.data.task).toMatchObject({
        dueDate: null,
        version: 6,
      });

      const myTasks = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/tasks`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(myTasks.status).toBe(200);
      expect(myTasks.body.data.summary).toMatchObject({
        total: 1,
        completed: 1,
        overdue: 0,
      });
      expect(myTasks.body.data.tasks).toContainEqual(
        expect.objectContaining({
          id: taskId,
          title: "Ship task workflow",
          canUpdate: true,
          project: { id: projectId, name: "Tenant-owned project" },
        }),
      );

      const ownerMyTasks = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/tasks`)
        .set("authorization", `Bearer ${accessToken}`);
      expect(ownerMyTasks.body.data.summary.total).toBe(0);

      const dashboard = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/dashboard`)
        .set("authorization", `Bearer ${accessToken}`);
      expect(dashboard.status).toBe(200);
      expect(dashboard.body.data.summary).toMatchObject({
        totalProjects: 1,
        completedTasks: 1,
        teamMembers: 2,
        overdueTasks: 0,
        totalTasks: 1,
      });
      expect(dashboard.body.data.projectProgress).toContainEqual(
        expect.objectContaining({
          id: projectId,
          totalTasks: 1,
          completedTasks: 1,
          progress: 100,
        }),
      );

      const projectList = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/projects`)
        .set("authorization", `Bearer ${accessToken}`);
      expect(projectList.status).toBe(200);
      expect(projectList.body.data.projects).toContainEqual(
        expect.objectContaining({
          id: projectId,
          name: "Tenant-owned project",
          ownerName: "Test Owner",
          totalTasks: 1,
          completedTasks: 1,
          progress: 100,
        }),
      );

      const memberProjectList = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/projects`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(memberProjectList.status).toBe(200);
      expect(memberProjectList.body.data.projects).toHaveLength(1);
      expect(memberProjectList.body.data.projects[0].id).toBe(projectId);

      const privateProject = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/projects`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ name: "Manager-only project" });
      expect(privateProject.status).toBe(201);
      const memberProjectsAfterPrivateCreate = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/projects`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(memberProjectsAfterPrivateCreate.body.data.projects).toHaveLength(
        1,
      );

      const invalidProjectDates = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/projects`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          name: "Invalid project dates",
          startDate: "2026-12-20",
          dueDate: "2026-12-10",
        });
      expect(invalidProjectDates.status).toBe(400);

      const tenantLeak = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/projects`)
        .set("authorization", `Bearer ${accessToken}`)
        .set("x-organization-id", orgB.id);
      expect(tenantLeak.status).toBe(403);

      const logout = await request(app)
        .post("/api/v1/auth/logout")
        .set("cookie", secondCookie);
      expect(logout.status).toBe(204);
      expect(logout.headers["set-cookie"][0]).toContain("Max-Age=0");
      const sessionId = decodeURIComponent(
        secondCookie.slice("worksphere_refresh=".length),
      ).split(".")[0];
      expect(verifyAccessToken(rotated.body.data.accessToken)?.sid).toBe(
        sessionId,
      );
      const revokedSession = await prisma.authSession.findUnique({
        where: { id: sessionId },
      });
      expect(revokedSession?.revokedAt).toBeInstanceOf(Date);

      const revokedAccess = await request(app)
        .get("/api/v1/auth/me")
        .set("authorization", `Bearer ${rotated.body.data.accessToken}`);
      expect(revokedAccess.status).toBe(401);
    } finally {
      await prisma.activityEvent.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.projectMembership.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.comment.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.attachment.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.task.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.milestone.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.project.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.authSession.deleteMany({
        where: { userId: { in: [owner.id, member.id] } },
      });
      await prisma.membership.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.organization.deleteMany({
        where: { id: { in: [orgA.id, orgB.id] } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: [owner.id, member.id] } },
      });
    }
  });
});
