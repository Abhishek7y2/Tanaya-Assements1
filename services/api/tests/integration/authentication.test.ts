import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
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
import { enqueueNotificationDelivery } from "../../src/notifications/notification-queue.js";
import { processNotificationDelivery } from "../../src/notifications/notification-processor.js";
import { enqueueWorkflowExecution } from "../../src/workflows/workflow-queue.js";
import { processWorkflowExecution } from "../../src/workflows/workflow-processor.js";
import { publishOrganizationEvent } from "../../src/realtime/realtime-bus.js";
import { processWebhookDelivery } from "../../src/webhooks/webhook-processor.js";
import { processExportJob } from "../../src/exports/export-processor.js";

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

      const invalidTaskEditDates = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({
          startDate: "2026-12-27",
          dueDate: "2026-12-25",
          expectedVersion: 6,
        });
      expect(invalidTaskEditDates.status).toBe(400);
      expect(invalidTaskEditDates.body.error.code).toBe("INVALID_TASK_DATES");

      const invalidTaskEditAssignee = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ assigneeId: `missing-user-${suffix}`, expectedVersion: 6 });
      expect(invalidTaskEditAssignee.status).toBe(400);
      expect(invalidTaskEditAssignee.body.error.code).toBe("INVALID_ASSIGNEE");

      const invalidTaskEditFields = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ title: " ", expectedVersion: 6 });
      expect(invalidTaskEditFields.status).toBe(400);

      const taskEdited = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({
          title: "Edited task title",
          description: "Revised release validation notes.",
          status: "IN_REVIEW",
          priority: "URGENT",
          assigneeId: null,
          startDate: "2026-12-10",
          dueDate: "2026-12-25",
          expectedVersion: 6,
        });
      expect(taskEdited.status).toBe(200);
      expect(taskEdited.body.data.task).toMatchObject({
        id: taskId,
        version: 7,
      });

      const taskEditActivity = await prisma.activityEvent.findMany({
        where: { organizationId: orgA.id, projectId, taskId },
        orderBy: { createdAt: "desc" },
        take: 2,
      });
      expect(taskEditActivity.map(({ action }) => action)).toEqual(
        expect.arrayContaining(["TASK_UPDATED", "TASK_ASSIGNED"]),
      );
      expect(
        taskEditActivity.find(({ action }) => action === "TASK_UPDATED")
          ?.details,
      ).toMatchObject({
        version: 7,
        changes: {
          title: {
            from: "Ship task workflow",
            to: "Edited task title",
          },
          status: { from: "DONE", to: "IN_REVIEW" },
          priority: { from: "HIGH", to: "URGENT" },
        },
      });

      const staleTaskEdit = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ title: "Stale edit must not win", expectedVersion: 6 });
      expect(staleTaskEdit.status).toBe(409);
      expect(staleTaskEdit.body.error).toMatchObject({
        code: "VERSION_CONFLICT",
        currentVersion: 7,
      });

      const crossTenantTaskEdit = await request(app)
        .patch(
          `/api/v1/organizations/${orgB.id}/projects/${projectId}/tasks/${taskId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ title: "Cross-tenant edit", expectedVersion: 7 });
      expect(crossTenantTaskEdit.status).toBe(404);

      await prisma.projectMembership.update({
        where: { projectId_userId: { projectId, userId: member.id } },
        data: { accessRole: ProjectAccessRole.VIEWER },
      });
      const unauthorizedTaskEdit = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ title: "Viewer cannot edit", expectedVersion: 7 });
      expect(unauthorizedTaskEdit.status).toBe(403);
      await prisma.projectMembership.update({
        where: { projectId_userId: { projectId, userId: member.id } },
        data: { accessRole: ProjectAccessRole.CONTRIBUTOR },
      });

      const myTasks = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/tasks`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(myTasks.status).toBe(200);
      expect(myTasks.body.data.summary).toMatchObject({
        total: 0,
        completed: 0,
        overdue: 0,
      });
      expect(myTasks.body.data.tasks).toHaveLength(0);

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
        completedTasks: 0,
        teamMembers: 2,
        overdueTasks: 0,
        totalTasks: 1,
      });
      expect(dashboard.body.data.projectProgress).toContainEqual(
        expect.objectContaining({
          id: projectId,
          totalTasks: 1,
          completedTasks: 0,
          progress: 0,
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
          completedTasks: 0,
          progress: 0,
        }),
      );

      const invalidSubtask = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/subtasks`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ title: " ", assigneeId: member.id });
      expect(invalidSubtask.status).toBe(400);

      const invalidSubtaskAssignee = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/subtasks`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({
          title: "Invalid subtask assignee",
          assigneeId: `missing-user-${suffix}`,
        });
      expect(invalidSubtaskAssignee.status).toBe(400);
      expect(invalidSubtaskAssignee.body.error.code).toBe("INVALID_ASSIGNEE");

      const subtaskCreated = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/subtasks`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ title: "Validate task details", assigneeId: member.id });
      expect(subtaskCreated.status).toBe(201);
      const subtaskId = subtaskCreated.body.data.subtask.id as string;
      expect(subtaskCreated.body.data.subtask).toMatchObject({
        title: "Validate task details",
        status: "TODO",
        priority: "NORMAL",
        dueDate: null,
        version: 1,
        assignee: { id: member.id, name: "Test Member" },
      });

      const crossTenantSubtask = await request(app)
        .post(
          `/api/v1/organizations/${orgB.id}/projects/${projectId}/tasks/${taskId}/subtasks`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ title: "Cross-tenant subtask" });
      expect(crossTenantSubtask.status).toBe(404);

      const nestedSubtask = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${subtaskId}/subtasks`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ title: "Nested subtasks are blocked" });
      expect(nestedSubtask.status).toBe(400);
      expect(nestedSubtask.body.error.code).toBe("NESTED_SUBTASK_NOT_ALLOWED");

      const invalidSubtaskStatus = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/subtasks/${subtaskId}/status`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ status: "IN_PROGRESS", expectedVersion: 1 });
      expect(invalidSubtaskStatus.status).toBe(400);

      const subtaskCompleted = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/subtasks/${subtaskId}/status`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ status: "DONE", expectedVersion: 1 });
      expect(subtaskCompleted.status).toBe(200);
      expect(subtaskCompleted.body.data.subtask).toMatchObject({
        id: subtaskId,
        status: "DONE",
        version: 2,
      });
      expect(subtaskCompleted.body.data.subtask.completedAt).toBeTruthy();

      const staleSubtaskStatus = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/subtasks/${subtaskId}/status`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ status: "TODO", expectedVersion: 1 });
      expect(staleSubtaskStatus.status).toBe(409);
      expect(staleSubtaskStatus.body.error).toMatchObject({
        code: "VERSION_CONFLICT",
        currentVersion: 2,
      });

      const subtaskReopened = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/subtasks/${subtaskId}/status`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ status: "TODO", expectedVersion: 2 });
      expect(subtaskReopened.status).toBe(200);
      expect(subtaskReopened.body.data.subtask).toMatchObject({
        id: subtaskId,
        status: "TODO",
        version: 3,
        completedAt: null,
      });

      await prisma.projectMembership.update({
        where: { projectId_userId: { projectId, userId: member.id } },
        data: { accessRole: ProjectAccessRole.VIEWER },
      });
      const unauthorizedSubtaskCreate = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/subtasks`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ title: "Viewer cannot add subtasks" });
      expect(unauthorizedSubtaskCreate.status).toBe(403);
      const unauthorizedSubtaskStatus = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/subtasks/${subtaskId}/status`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ status: "DONE", expectedVersion: 3 });
      expect(unauthorizedSubtaskStatus.status).toBe(403);
      await prisma.projectMembership.update({
        where: { projectId_userId: { projectId, userId: member.id } },
        data: { accessRole: ProjectAccessRole.CONTRIBUTOR },
      });
      const taskDetails = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(taskDetails.status).toBe(200);
      expect(taskDetails.body.data.task).toMatchObject({
        id: taskId,
        title: "Edited task title",
        description: "Revised release validation notes.",
        status: "IN_REVIEW",
        priority: "URGENT",
        startDate: "2026-12-10T00:00:00.000Z",
        dueDate: "2026-12-25T00:00:00.000Z",
        project: { id: projectId, name: "Tenant-owned project" },
        assignee: null,
        createdBy: { id: owner.id, name: "Test Owner" },
        counts: { subtasks: 1, comments: 0, attachments: 0 },
        canUpdate: true,
      });
      expect(taskDetails.body.data.task.subtasks).toContainEqual(
        expect.objectContaining({
          title: "Validate task details",
          status: "TODO",
          version: 3,
          assignee: expect.objectContaining({
            id: member.id,
            name: "Test Member",
          }),
        }),
      );
      expect(taskDetails.body.data.task.activity).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            action: "TASK_CREATED",
            actor: { id: owner.id, name: "Test Owner" },
          }),
          expect.objectContaining({ action: "TASK_COMPLETED" }),
          expect.objectContaining({ action: "TASK_UPDATED" }),
          expect.objectContaining({ action: "TASK_ASSIGNED" }),
        ]),
      );

      const crossTenantTaskDetails = await request(app)
        .get(
          `/api/v1/organizations/${orgB.id}/projects/${projectId}/tasks/${taskId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(crossTenantTaskDetails.status).toBe(404);

      const emptyTaskComments = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(emptyTaskComments.status).toBe(200);
      expect(emptyTaskComments.body.data.comments).toEqual([]);

      const invalidTaskComment = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ body: " " });
      expect(invalidTaskComment.status).toBe(400);

      const commentWithUnknownField = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ body: "Valid body", unexpected: true });
      expect(commentWithUnknownField.status).toBe(400);

      const memberCommentCreated = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ body: "First review note" });
      expect(memberCommentCreated.status).toBe(201);
      const memberCommentId = memberCommentCreated.body.data.comment
        .id as string;
      expect(memberCommentCreated.body.data.comment).toMatchObject({
        body: "First review note",
        authorId: member.id,
        author: { id: member.id, name: "Test Member" },
        canEdit: true,
        canDelete: true,
      });

      const ownerCommentCreated = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${accessToken}`)
        .send({ body: "Owner follow-up" });
      expect(ownerCommentCreated.status).toBe(201);
      const ownerCommentId = ownerCommentCreated.body.data.comment.id as string;

      const taskComments = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(taskComments.status).toBe(200);
      expect(taskComments.body.data.comments).toHaveLength(2);
      expect(taskComments.body.data.comments[0]).toMatchObject({
        id: memberCommentId,
        canEdit: true,
        canDelete: true,
      });
      expect(taskComments.body.data.comments[1]).toMatchObject({
        id: ownerCommentId,
        canEdit: false,
        canDelete: false,
      });

      const commentAddedActivity = await prisma.activityEvent.findFirst({
        where: {
          organizationId: orgA.id,
          projectId,
          taskId,
          action: "COMMENT_ADDED",
        },
      });
      expect(commentAddedActivity).not.toBeNull();

      const editOtherComment = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments/${ownerCommentId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ body: "Member cannot edit owner comment" });
      expect(editOtherComment.status).toBe(403);

      const memberCommentEdited = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments/${memberCommentId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ body: "First review note, updated" });
      expect(memberCommentEdited.status).toBe(200);
      expect(memberCommentEdited.body.data.comment).toMatchObject({
        id: memberCommentId,
        body: "First review note, updated",
        canEdit: true,
        canDelete: true,
      });

      const deleteOtherComment = await request(app)
        .delete(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments/${ownerCommentId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(deleteOtherComment.status).toBe(403);

      const crossTenantTaskComments = await request(app)
        .get(
          `/api/v1/organizations/${orgB.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(crossTenantTaskComments.status).toBe(404);

      await prisma.projectMembership.update({
        where: { projectId_userId: { projectId, userId: member.id } },
        data: { accessRole: ProjectAccessRole.VIEWER },
      });
      const viewerCommentCreate = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ body: "Viewer cannot comment" });
      expect(viewerCommentCreate.status).toBe(403);
      const viewerCommentEdit = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments/${memberCommentId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ body: "Viewer cannot edit" });
      expect(viewerCommentEdit.status).toBe(403);
      const viewerTaskComments = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(viewerTaskComments.status).toBe(200);
      expect(
        viewerTaskComments.body.data.comments.find(
          (comment: { id: string }) => comment.id === memberCommentId,
        ),
      ).toMatchObject({ canEdit: false, canDelete: false });
      await prisma.projectMembership.update({
        where: { projectId_userId: { projectId, userId: member.id } },
        data: { accessRole: ProjectAccessRole.CONTRIBUTOR },
      });

      const ownerDeletesMemberComment = await request(app)
        .delete(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments/${memberCommentId}`,
        )
        .set("authorization", `Bearer ${accessToken}`);
      expect(ownerDeletesMemberComment.status).toBe(200);

      const ownerCommentEdited = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments/${ownerCommentId}`,
        )
        .set("authorization", `Bearer ${accessToken}`)
        .send({ body: "Owner follow-up, updated" });
      expect(ownerCommentEdited.status).toBe(200);
      expect(ownerCommentEdited.body.data.comment.body).toBe(
        "Owner follow-up, updated",
      );

      const finalTaskComments = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(finalTaskComments.body.data.comments).toEqual([
        expect.objectContaining({
          id: ownerCommentId,
          body: "Owner follow-up, updated",
        }),
      ]);

      const invalidCommentParent = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ body: "Reply to missing parent", parentId: "missing-comment" });
      expect(invalidCommentParent.status).toBe(400);
      expect(invalidCommentParent.body.error.code).toBe(
        "INVALID_PARENT_COMMENT",
      );

      const invalidCommentMention = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({
          body: "Mentioning a non-member",
          mentionUserIds: [`missing-user-${suffix}`],
        });
      expect(invalidCommentMention.status).toBe(400);
      expect(invalidCommentMention.body.error.code).toBe("INVALID_MENTION");

      const commentReplyCreated = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({
          body: "@Test Member replying to the owner follow-up",
          parentId: ownerCommentId,
          mentionUserIds: [member.id],
        });
      expect(commentReplyCreated.status).toBe(201);
      const commentReplyId = commentReplyCreated.body.data.comment.id as string;
      expect(commentReplyCreated.body.data.comment).toMatchObject({
        body: "@Test Member replying to the owner follow-up",
        parentId: ownerCommentId,
        authorId: member.id,
        mentions: [
          expect.objectContaining({ id: member.id, name: "Test Member" }),
        ],
        reactions: [],
        replies: [],
      });

      const nestedCommentReply = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ body: "Nested replies are blocked", parentId: commentReplyId });
      expect(nestedCommentReply.status).toBe(400);
      expect(nestedCommentReply.body.error.code).toBe(
        "NESTED_COMMENT_NOT_ALLOWED",
      );

      const taskCommentsWithReply = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(taskCommentsWithReply.status).toBe(200);
      expect(taskCommentsWithReply.body.data.comments).toHaveLength(1);
      expect(taskCommentsWithReply.body.data.comments[0]).toMatchObject({
        id: ownerCommentId,
        replies: [
          expect.objectContaining({
            id: commentReplyId,
            parentId: ownerCommentId,
            mentions: [
              expect.objectContaining({ id: member.id, name: "Test Member" }),
            ],
          }),
        ],
      });

      const invalidCommentReaction = await request(app)
        .put(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments/${ownerCommentId}/reactions`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ emoji: "🚀" });
      expect(invalidCommentReaction.status).toBe(400);

      const memberCommentReaction = await request(app)
        .put(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments/${ownerCommentId}/reactions`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ emoji: "👍" });
      expect(memberCommentReaction.status).toBe(200);
      expect(memberCommentReaction.body.data.reactions).toEqual([
        { emoji: "👍", count: 1, reactedByMe: true },
      ]);

      const repeatedCommentReaction = await request(app)
        .put(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments/${ownerCommentId}/reactions`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ emoji: "👍" });
      expect(repeatedCommentReaction.status).toBe(200);
      expect(repeatedCommentReaction.body.data.reactions).toEqual([
        { emoji: "👍", count: 1, reactedByMe: true },
      ]);

      const ownerCommentReaction = await request(app)
        .put(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments/${ownerCommentId}/reactions`,
        )
        .set("authorization", `Bearer ${accessToken}`)
        .send({ emoji: "👍" });
      expect(ownerCommentReaction.status).toBe(200);
      expect(ownerCommentReaction.body.data.reactions).toEqual([
        { emoji: "👍", count: 2, reactedByMe: true },
      ]);

      const removedCommentReaction = await request(app)
        .delete(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments/${ownerCommentId}/reactions`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ emoji: "👍" });
      expect(removedCommentReaction.status).toBe(200);
      expect(removedCommentReaction.body.data.reactions).toEqual([
        { emoji: "👍", count: 1, reactedByMe: false },
      ]);

      const crossTenantCommentReaction = await request(app)
        .put(
          `/api/v1/organizations/${orgB.id}/projects/${projectId}/tasks/${taskId}/comments/${ownerCommentId}/reactions`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ emoji: "❤️" });
      expect(crossTenantCommentReaction.status).toBe(404);

      await prisma.projectMembership.update({
        where: { projectId_userId: { projectId, userId: member.id } },
        data: { accessRole: ProjectAccessRole.VIEWER },
      });
      const viewerCommentReaction = await request(app)
        .put(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments/${ownerCommentId}/reactions`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ emoji: "❤️" });
      expect(viewerCommentReaction.status).toBe(403);
      await prisma.projectMembership.update({
        where: { projectId_userId: { projectId, userId: member.id } },
        data: { accessRole: ProjectAccessRole.CONTRIBUTOR },
      });

      const emptyTaskAttachments = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/attachments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(emptyTaskAttachments.status).toBe(200);
      expect(emptyTaskAttachments.body.data.attachments).toEqual([]);

      const missingAttachmentFile = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/attachments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({});
      expect(missingAttachmentFile.status).toBe(400);

      const invalidAttachmentType = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/attachments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .attach("file", Buffer.from("not an allowed executable"), {
          filename: "bad.exe",
          contentType: "application/octet-stream",
        });
      expect(invalidAttachmentType.status).toBe(400);
      expect(invalidAttachmentType.body.error.code).toBe("INVALID_FILE_TYPE");

      const memberAttachmentUploaded = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/attachments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .attach("file", Buffer.from("hello attachments"), {
          filename: "notes.txt",
          contentType: "text/plain",
        });
      expect(memberAttachmentUploaded.status).toBe(201);
      const memberAttachmentId = memberAttachmentUploaded.body.data.attachment
        .id as string;
      expect(memberAttachmentUploaded.body.data.attachment).toMatchObject({
        fileName: "notes.txt",
        contentType: "text/plain",
        sizeBytes: 17,
        uploadedById: member.id,
        canDelete: true,
      });

      const ownerAttachmentUploaded = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/attachments`,
        )
        .set("authorization", `Bearer ${accessToken}`)
        .attach("file", Buffer.from("%PDF-1.4 test"), {
          filename: "policy.pdf",
          contentType: "application/pdf",
        });
      expect(ownerAttachmentUploaded.status).toBe(201);
      const ownerAttachmentId = ownerAttachmentUploaded.body.data.attachment
        .id as string;

      const taskAttachments = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/attachments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(taskAttachments.status).toBe(200);
      expect(taskAttachments.body.data.attachments).toHaveLength(2);
      expect(taskAttachments.body.data.attachments[0]).toMatchObject({
        id: memberAttachmentId,
        canDelete: true,
      });
      expect(taskAttachments.body.data.attachments[1]).toMatchObject({
        id: ownerAttachmentId,
        canDelete: false,
      });

      const downloadedAttachment = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/attachments/${memberAttachmentId}/download`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .buffer(true);
      expect(downloadedAttachment.status).toBe(200);
      expect(downloadedAttachment.headers["content-disposition"]).toContain(
        'attachment; filename="notes.txt"',
      );
      expect(downloadedAttachment.text).toContain("hello attachments");

      const previewedAttachment = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/attachments/${memberAttachmentId}/download?inline=1`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .buffer(true);
      expect(previewedAttachment.status).toBe(200);
      expect(previewedAttachment.headers["content-disposition"]).toContain(
        'inline; filename="notes.txt"',
      );

      const crossTenantAttachmentDownload = await request(app)
        .get(
          `/api/v1/organizations/${orgB.id}/projects/${projectId}/tasks/${taskId}/attachments/${memberAttachmentId}/download`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(crossTenantAttachmentDownload.status).toBe(404);

      await prisma.projectMembership.update({
        where: { projectId_userId: { projectId, userId: member.id } },
        data: { accessRole: ProjectAccessRole.VIEWER },
      });
      const viewerAttachmentUpload = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/attachments`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .attach("file", Buffer.from("viewer upload"), {
          filename: "viewer.txt",
          contentType: "text/plain",
        });
      expect(viewerAttachmentUpload.status).toBe(403);
      const viewerAttachmentDownload = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/attachments/${memberAttachmentId}/download`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .buffer(true);
      expect(viewerAttachmentDownload.status).toBe(200);
      const viewerAttachmentDelete = await request(app)
        .delete(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/attachments/${memberAttachmentId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(viewerAttachmentDelete.status).toBe(403);
      await prisma.projectMembership.update({
        where: { projectId_userId: { projectId, userId: member.id } },
        data: { accessRole: ProjectAccessRole.CONTRIBUTOR },
      });

      const deleteOtherAttachment = await request(app)
        .delete(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/attachments/${ownerAttachmentId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(deleteOtherAttachment.status).toBe(403);

      const ownerDeletesMemberAttachment = await request(app)
        .delete(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/attachments/${memberAttachmentId}`,
        )
        .set("authorization", `Bearer ${accessToken}`);
      expect(ownerDeletesMemberAttachment.status).toBe(200);

      const deletedAttachmentDownload = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/attachments/${memberAttachmentId}/download`,
        )
        .set("authorization", `Bearer ${accessToken}`);
      expect(deletedAttachmentDownload.status).toBe(404);

      const ownerDeletesOwnAttachment = await request(app)
        .delete(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/attachments/${ownerAttachmentId}`,
        )
        .set("authorization", `Bearer ${accessToken}`);
      expect(ownerDeletesOwnAttachment.status).toBe(200);

      const emptyMilestones = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(emptyMilestones.status).toBe(200);
      expect(emptyMilestones.body.data).toMatchObject({
        milestones: [],
        canUpdate: true,
      });

      const invalidMilestoneDates = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({
          name: "Invalid milestone dates",
          startDate: "2026-12-20",
          dueDate: "2026-12-19",
        });
      expect(invalidMilestoneDates.status).toBe(400);
      expect(invalidMilestoneDates.body.error.code).toBe(
        "INVALID_MILESTONE_DATES",
      );

      const invalidMilestoneOwner = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({
          name: "Invalid milestone owner",
          ownerId: `missing-user-${suffix}`,
        });
      expect(invalidMilestoneOwner.status).toBe(400);
      expect(invalidMilestoneOwner.body.error.code).toBe(
        "INVALID_MILESTONE_OWNER",
      );

      const milestoneCreated = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({
          name: "Beta launch",
          description: "Beta delivery checkpoint",
          status: "IN_PROGRESS",
          ownerId: member.id,
          startDate: "2026-12-15",
          dueDate: "2026-12-22",
        });
      expect(milestoneCreated.status).toBe(201);
      const milestoneId = milestoneCreated.body.data.milestone.id as string;
      expect(milestoneCreated.body.data.milestone).toMatchObject({
        name: "Beta launch",
        description: "Beta delivery checkpoint",
        status: "IN_PROGRESS",
        startDate: "2026-12-15T00:00:00.000Z",
        dueDate: "2026-12-22T00:00:00.000Z",
        version: 1,
        owner: { id: member.id, name: "Test Member" },
        project: { id: projectId, name: "Tenant-owned project" },
        counts: { tasks: 0, completedTasks: 0 },
        canUpdate: true,
      });

      const launchMilestoneCreated = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones`,
        )
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          name: "Launch",
          status: "NOT_STARTED",
          dueDate: "2026-12-31",
        });
      expect(launchMilestoneCreated.status).toBe(201);
      const launchMilestoneId = launchMilestoneCreated.body.data.milestone
        .id as string;

      const milestonesList = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(milestonesList.status).toBe(200);
      expect(
        milestonesList.body.data.milestones.map(
          (milestone: { id: string }) => milestone.id,
        ),
      ).toEqual([milestoneId, launchMilestoneId]);

      const crossTenantMilestones = await request(app)
        .get(
          `/api/v1/organizations/${orgB.id}/projects/${projectId}/milestones`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(crossTenantMilestones.status).toBe(404);

      const milestoneTaskCreated = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks`)
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({
          title: "Milestone linked task",
          milestoneId,
        });
      expect(milestoneTaskCreated.status).toBe(201);

      const milestonesWithTaskCounts = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(milestonesWithTaskCounts.body.data.milestones[0]).toMatchObject({
        id: milestoneId,
        counts: { tasks: 1, completedTasks: 0 },
      });

      const deleteLinkedMilestone = await request(app)
        .delete(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones/${milestoneId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(deleteLinkedMilestone.status).toBe(409);
      expect(deleteLinkedMilestone.body.error.code).toBe("MILESTONE_IN_USE");

      const invalidMilestoneEditDates = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones/${milestoneId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ dueDate: "2026-12-14", expectedVersion: 1 });
      expect(invalidMilestoneEditDates.status).toBe(400);
      expect(invalidMilestoneEditDates.body.error.code).toBe(
        "INVALID_MILESTONE_DATES",
      );

      const invalidMilestoneEditOwner = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones/${milestoneId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({
          ownerId: `missing-user-${suffix}`,
          expectedVersion: 1,
        });
      expect(invalidMilestoneEditOwner.status).toBe(400);
      expect(invalidMilestoneEditOwner.body.error.code).toBe(
        "INVALID_MILESTONE_OWNER",
      );

      const milestoneUpdated = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones/${milestoneId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({
          status: "COMPLETED",
          dueDate: "2026-12-20",
          expectedVersion: 1,
        });
      expect(milestoneUpdated.status).toBe(200);
      expect(milestoneUpdated.body.data.milestone).toMatchObject({
        id: milestoneId,
        status: "COMPLETED",
        dueDate: "2026-12-20T00:00:00.000Z",
        version: 2,
      });
      expect(milestoneUpdated.body.data.milestone.completedAt).toBeTruthy();

      const staleMilestoneUpdate = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones/${milestoneId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ name: "Stale milestone edit", expectedVersion: 1 });
      expect(staleMilestoneUpdate.status).toBe(409);
      expect(staleMilestoneUpdate.body.error).toMatchObject({
        code: "VERSION_CONFLICT",
        currentVersion: 2,
      });

      await prisma.projectMembership.update({
        where: { projectId_userId: { projectId, userId: member.id } },
        data: { accessRole: ProjectAccessRole.VIEWER },
      });
      const viewerMilestones = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(viewerMilestones.status).toBe(200);
      expect(viewerMilestones.body.data.canUpdate).toBe(false);
      const viewerMilestoneCreate = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ name: "Viewer milestone" });
      expect(viewerMilestoneCreate.status).toBe(403);
      const viewerMilestoneEdit = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones/${milestoneId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ name: "Viewer edit", expectedVersion: 2 });
      expect(viewerMilestoneEdit.status).toBe(403);
      const viewerMilestoneDelete = await request(app)
        .delete(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones/${launchMilestoneId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(viewerMilestoneDelete.status).toBe(403);
      await prisma.projectMembership.update({
        where: { projectId_userId: { projectId, userId: member.id } },
        data: { accessRole: ProjectAccessRole.CONTRIBUTOR },
      });

      const launchMilestoneDeleted = await request(app)
        .delete(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/milestones/${launchMilestoneId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(launchMilestoneDeleted.status).toBe(200);

      const candidate = await prisma.user.create({
        data: {
          email: `candidate-${suffix}@example.test`,
          name: "Candidate Member",
          passwordHash,
        },
      });
      await prisma.membership.create({
        data: {
          organizationId: orgA.id,
          userId: candidate.id,
          role: OrganizationRole.TEAM_MEMBER,
          status: MembershipStatus.ACTIVE,
        },
      });

      const membershipsBeforeAdd = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/memberships`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(membershipsBeforeAdd.status).toBe(200);
      expect(membershipsBeforeAdd.body.data.canManage).toBe(false);
      expect(membershipsBeforeAdd.body.data.eligibleMembers).toContainEqual(
        expect.objectContaining({
          id: candidate.id,
          name: "Candidate Member",
          role: "TEAM_MEMBER",
        }),
      );

      const contributorAddProjectMember = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/projects/${projectId}/members`)
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ userId: candidate.id, accessRole: "CONTRIBUTOR" });
      expect(contributorAddProjectMember.status).toBe(403);

      const contributorPatchProject = await request(app)
        .patch(`/api/v1/organizations/${orgA.id}/projects/${projectId}`)
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ name: "Contributor rename", expectedVersion: 1 });
      expect(contributorPatchProject.status).toBe(403);

      const ownerAddsProjectMember = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/projects/${projectId}/members`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ userId: candidate.id, accessRole: "CONTRIBUTOR" });
      expect(ownerAddsProjectMember.status).toBe(201);
      expect(ownerAddsProjectMember.body.data.membership).toMatchObject({
        userId: candidate.id,
        accessRole: "CONTRIBUTOR",
        organizationRole: "TEAM_MEMBER",
        user: { id: candidate.id, name: "Candidate Member" },
      });

      const duplicateProjectMember = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/projects/${projectId}/members`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ userId: candidate.id, accessRole: "VIEWER" });
      expect(duplicateProjectMember.status).toBe(409);
      expect(duplicateProjectMember.body.error.code).toBe(
        "PROJECT_MEMBER_ALREADY_EXISTS",
      );

      const invalidProjectEditDates = await request(app)
        .patch(`/api/v1/organizations/${orgA.id}/projects/${projectId}`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ dueDate: "2026-12-03", expectedVersion: 1 });
      expect(invalidProjectEditDates.status).toBe(400);
      expect(invalidProjectEditDates.body.error.code).toBe(
        "INVALID_PROJECT_DATES",
      );

      const projectUpdatedByOwner = await request(app)
        .patch(`/api/v1/organizations/${orgA.id}/projects/${projectId}`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          name: "Tenant-owned project renamed",
          status: "ACTIVE",
          dueDate: "2026-12-28",
          expectedVersion: 1,
        });
      expect(projectUpdatedByOwner.status).toBe(200);
      expect(projectUpdatedByOwner.body.data.project).toMatchObject({
        id: projectId,
        name: "Tenant-owned project renamed",
        status: "ACTIVE",
        dueDate: "2026-12-28T00:00:00.000Z",
        version: 2,
        canManage: true,
      });

      const staleProjectUpdate = await request(app)
        .patch(`/api/v1/organizations/${orgA.id}/projects/${projectId}`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ name: "Stale project rename", expectedVersion: 1 });
      expect(staleProjectUpdate.status).toBe(409);
      expect(staleProjectUpdate.body.error).toMatchObject({
        code: "VERSION_CONFLICT",
        currentVersion: 2,
      });

      const ownerChangesCandidateRole = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/members/${candidate.id}`,
        )
        .set("authorization", `Bearer ${accessToken}`)
        .send({ accessRole: "VIEWER" });
      expect(ownerChangesCandidateRole.status).toBe(200);
      expect(ownerChangesCandidateRole.body.data.membership.accessRole).toBe(
        "VIEWER",
      );

      const selfProjectRoleChange = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/members/${owner.id}`,
        )
        .set("authorization", `Bearer ${accessToken}`)
        .send({ accessRole: "CONTRIBUTOR" });
      expect(selfProjectRoleChange.status).toBe(400);
      expect(selfProjectRoleChange.body.error.code).toBe(
        "SELF_PROJECT_MEMBERSHIP_CHANGE",
      );

      const ownerRemovesCandidate = await request(app)
        .delete(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/members/${candidate.id}`,
        )
        .set("authorization", `Bearer ${accessToken}`);
      expect(ownerRemovesCandidate.status).toBe(200);

      const removedCandidateDeleteAgain = await request(app)
        .delete(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/members/${candidate.id}`,
        )
        .set("authorization", `Bearer ${accessToken}`);
      expect(removedCandidateDeleteAgain.status).toBe(404);

      await prisma.projectMembership.deleteMany({
        where: { userId: candidate.id },
      });
      await prisma.membership.delete({
        where: {
          userId_organizationId: {
            userId: candidate.id,
            organizationId: orgA.id,
          },
        },
      });
      await prisma.user.delete({ where: { id: candidate.id } });

      const pmUser = await prisma.user.create({
        data: {
          email: `manager-${suffix}@example.test`,
          name: "Test Manager",
          passwordHash,
        },
      });
      await prisma.membership.create({
        data: {
          organizationId: orgA.id,
          userId: pmUser.id,
          role: OrganizationRole.PROJECT_MANAGER,
          status: MembershipStatus.ACTIVE,
        },
      });
      const pmLogin = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: pmUser.email, password });
      expect(pmLogin.status).toBe(200);
      const pmAccessToken = pmLogin.body.data.accessToken as string;

      const candidateUser = await prisma.user.create({
        data: {
          email: `invitee-${suffix}@example.test`,
          name: "Invited Member",
          passwordHash,
        },
      });
      const candidateLogin = await request(app)
        .post("/api/v1/auth/login")
        .send({ email: candidateUser.email, password });
      expect(candidateLogin.status).toBe(200);
      const candidateAccessToken = candidateLogin.body.data
        .accessToken as string;

      const teamMemberDirectoryDenied = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/members`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(teamMemberDirectoryDenied.status).toBe(403);

      const organizationMembers = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/members`)
        .set("authorization", `Bearer ${accessToken}`);
      expect(organizationMembers.status).toBe(200);
      expect(organizationMembers.body.data.members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            userId: owner.id,
            role: "OWNER",
            status: "ACTIVE",
          }),
          expect.objectContaining({
            userId: pmUser.id,
            role: "PROJECT_MANAGER",
            status: "ACTIVE",
          }),
        ]),
      );

      const pmRoleChangeDenied = await request(app)
        .patch(`/api/v1/organizations/${orgA.id}/members/${member.id}`)
        .set("authorization", `Bearer ${pmAccessToken}`)
        .send({ role: "AUDITOR" });
      expect(pmRoleChangeDenied.status).toBe(403);

      const selfOrganizationRoleChange = await request(app)
        .patch(`/api/v1/organizations/${orgA.id}/members/${owner.id}`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ role: "TEAM_MEMBER" });
      expect(selfOrganizationRoleChange.status).toBe(400);
      expect(selfOrganizationRoleChange.body.error.code).toBe(
        "SELF_MEMBERSHIP_CHANGE",
      );

      const pmInviteOwnerDenied = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/invitations`)
        .set("authorization", `Bearer ${pmAccessToken}`)
        .send({
          email: `boss-${suffix}@example.test`,
          role: "OWNER",
        });
      expect(pmInviteOwnerDenied.status).toBe(403);

      const candidateInvitation = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/invitations`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ email: candidateUser.email, role: "TEAM_MEMBER" });
      expect(candidateInvitation.status).toBe(201);
      const candidateInvitationToken = candidateInvitation.body.data
        .token as string;
      expect(candidateInvitation.body.data.invitation).toMatchObject({
        email: candidateUser.email,
        role: "TEAM_MEMBER",
        status: "PENDING",
      });
      expect(
        candidateInvitation.body.data.invitation.tokenHash,
      ).toBeUndefined();

      const duplicateCandidateInvitation = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/invitations`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ email: candidateUser.email, role: "TEAM_MEMBER" });
      expect(duplicateCandidateInvitation.status).toBe(409);
      expect(duplicateCandidateInvitation.body.error.code).toBe(
        "INVITATION_ALREADY_PENDING",
      );

      const validatedCandidateInvitation = await request(app).get(
        `/api/v1/auth/invitations/validate?token=${encodeURIComponent(candidateInvitationToken)}`,
      );
      expect(validatedCandidateInvitation.status).toBe(200);
      expect(validatedCandidateInvitation.body.data).toMatchObject({
        valid: true,
        invitation: {
          email: candidateUser.email,
          role: "TEAM_MEMBER",
          status: "PENDING",
          organization: { id: orgA.id },
        },
      });

      const wrongUserAcceptsInvitation = await request(app)
        .post("/api/v1/auth/invitations/accept-authenticated")
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ token: candidateInvitationToken });
      expect(wrongUserAcceptsInvitation.status).toBe(403);
      expect(wrongUserAcceptsInvitation.body.error.code).toBe(
        "INVITATION_EMAIL_MISMATCH",
      );

      const candidateAcceptsInvitation = await request(app)
        .post("/api/v1/auth/invitations/accept-authenticated")
        .set("authorization", `Bearer ${candidateAccessToken}`)
        .send({ token: candidateInvitationToken });
      expect(candidateAcceptsInvitation.status).toBe(200);
      expect(candidateAcceptsInvitation.body.data).toMatchObject({
        organizationId: orgA.id,
        role: "TEAM_MEMBER",
      });

      const repeatedInvitationAcceptance = await request(app)
        .post("/api/v1/auth/invitations/accept-authenticated")
        .set("authorization", `Bearer ${candidateAccessToken}`)
        .send({ token: candidateInvitationToken });
      expect(repeatedInvitationAcceptance.status).toBe(409);

      const candidateProjectsAfterAcceptance = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/projects`)
        .set("authorization", `Bearer ${candidateAccessToken}`);
      expect(candidateProjectsAfterAcceptance.status).toBe(200);

      const suspendCandidate = await request(app)
        .patch(`/api/v1/organizations/${orgA.id}/members/${candidateUser.id}`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ status: "SUSPENDED" });
      expect(suspendCandidate.status).toBe(200);
      expect(suspendCandidate.body.data.member.status).toBe("SUSPENDED");

      const suspendedCandidateProjects = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/projects`)
        .set("authorization", `Bearer ${candidateAccessToken}`);
      expect([401, 404]).toContain(suspendedCandidateProjects.status);

      const reactivateCandidate = await request(app)
        .patch(`/api/v1/organizations/${orgA.id}/members/${candidateUser.id}`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ status: "ACTIVE" });
      expect(reactivateCandidate.status).toBe(200);

      const expiredInvitationCreated = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/invitations`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          email: `expired-${suffix}@example.test`,
          role: "TEAM_MEMBER",
        });
      expect(expiredInvitationCreated.status).toBe(201);
      const expiredInvitationId = expiredInvitationCreated.body.data.invitation
        .id as string;
      const expiredInvitationToken = expiredInvitationCreated.body.data
        .token as string;
      await prisma.invitation.update({
        where: { id: expiredInvitationId },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      const validatedExpiredInvitation = await request(app).get(
        `/api/v1/auth/invitations/validate?token=${encodeURIComponent(expiredInvitationToken)}`,
      );
      expect(validatedExpiredInvitation.body.data).toMatchObject({
        valid: false,
        invitation: { status: "EXPIRED" },
      });
      const expiredInvitationAcceptance = await request(app)
        .post("/api/v1/auth/invitations/accept-authenticated")
        .set("authorization", `Bearer ${accessToken}`)
        .send({ token: expiredInvitationToken });
      expect(expiredInvitationAcceptance.status).toBe(409);

      const revokedInvitationCreated = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/invitations`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          email: `revoked-${suffix}@example.test`,
          role: "AUDITOR",
        });
      expect(revokedInvitationCreated.status).toBe(201);
      const revokedInvitationId = revokedInvitationCreated.body.data.invitation
        .id as string;
      const revokedInvitationToken = revokedInvitationCreated.body.data
        .token as string;
      const revokeInvitation = await request(app)
        .delete(
          `/api/v1/organizations/${orgA.id}/invitations/${revokedInvitationId}`,
        )
        .set("authorization", `Bearer ${accessToken}`);
      expect(revokeInvitation.status).toBe(200);
      expect(revokeInvitation.body.data.invitation.status).toBe("REVOKED");
      const validatedRevokedInvitation = await request(app).get(
        `/api/v1/auth/invitations/validate?token=${encodeURIComponent(revokedInvitationToken)}`,
      );
      expect(validatedRevokedInvitation.body.data).toMatchObject({
        valid: false,
        invitation: { status: "REVOKED" },
      });

      const newUserInvitation = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/invitations`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          email: `newuser-${suffix}@example.test`,
          role: "TEAM_MEMBER",
        });
      expect(newUserInvitation.status).toBe(201);
      const newUserInvitationToken = newUserInvitation.body.data
        .token as string;
      const newUserAcceptance = await request(app)
        .post("/api/v1/auth/invitations/accept")
        .send({
          token: newUserInvitationToken,
          name: "New Invited User",
          password: "invited-user-password-2026",
        });
      expect(newUserAcceptance.status).toBe(201);
      expect(newUserAcceptance.body.data.user).toMatchObject({
        email: `newuser-${suffix}@example.test`,
        name: "New Invited User",
      });
      const newUserOrganizations = await request(app)
        .get("/api/v1/auth/organizations")
        .set(
          "authorization",
          `Bearer ${newUserAcceptance.body.data.accessToken}`,
        );
      expect(newUserOrganizations.status).toBe(200);
      expect(newUserOrganizations.body.data.organizations).toContainEqual(
        expect.objectContaining({ id: orgA.id, role: "TEAM_MEMBER" }),
      );

      const emptyTeamsForMember = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/teams`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(emptyTeamsForMember.status).toBe(200);
      expect(emptyTeamsForMember.body.data).toMatchObject({
        teams: [],
        canManage: false,
      });

      const memberCreateTeamDenied = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/teams`)
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ name: "Member team" });
      expect(memberCreateTeamDenied.status).toBe(403);

      const teamCreated = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/teams`)
        .set("authorization", `Bearer ${pmAccessToken}`)
        .send({
          name: "Delivery",
          description: "Delivery team",
          leadUserId: pmUser.id,
          memberUserIds: [member.id],
        });
      expect(teamCreated.status).toBe(201);
      const teamId = teamCreated.body.data.team.id as string;
      expect(teamCreated.body.data.team).toMatchObject({
        name: "Delivery",
        description: "Delivery team",
        leadUserId: pmUser.id,
        version: 1,
        lead: { id: pmUser.id, name: "Test Manager" },
        counts: { members: 2 },
      });
      expect(teamCreated.body.data.team.members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ userId: pmUser.id }),
          expect.objectContaining({ userId: member.id }),
        ]),
      );

      const duplicateTeamName = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/teams`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ name: "delivery" });
      expect(duplicateTeamName.status).toBe(409);
      expect(duplicateTeamName.body.error.code).toBe(
        "TEAM_NAME_ALREADY_EXISTS",
      );

      const teamsForMember = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/teams`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(teamsForMember.status).toBe(200);
      expect(teamsForMember.body.data.canManage).toBe(false);
      expect(teamsForMember.body.data.teams).toEqual([
        expect.objectContaining({ id: teamId, counts: { members: 2 } }),
      ]);

      const crossTenantTeams = await request(app)
        .get(`/api/v1/organizations/${orgB.id}/teams`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(crossTenantTeams.status).toBe(404);

      const teamDetail = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/teams/${teamId}`)
        .set("authorization", `Bearer ${accessToken}`);
      expect(teamDetail.status).toBe(200);
      expect(teamDetail.body.data.eligibleMembers).toContainEqual(
        expect.objectContaining({ id: candidateUser.id }),
      );

      const ownerAddsTeamMember = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/teams/${teamId}/members`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ userId: candidateUser.id });
      expect(ownerAddsTeamMember.status).toBe(201);
      expect(ownerAddsTeamMember.body.data.team.counts).toEqual({
        members: 3,
      });

      const duplicateTeamMember = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/teams/${teamId}/members`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ userId: candidateUser.id });
      expect(duplicateTeamMember.status).toBe(409);
      expect(duplicateTeamMember.body.error.code).toBe(
        "TEAM_MEMBER_ALREADY_EXISTS",
      );

      const teamUpdated = await request(app)
        .patch(`/api/v1/organizations/${orgA.id}/teams/${teamId}`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          name: "Delivery team",
          leadUserId: candidateUser.id,
          expectedVersion: 1,
        });
      expect(teamUpdated.status).toBe(200);
      expect(teamUpdated.body.data.team).toMatchObject({
        id: teamId,
        name: "Delivery team",
        version: 2,
        lead: { id: candidateUser.id, name: "Invited Member" },
      });

      const staleTeamUpdate = await request(app)
        .patch(`/api/v1/organizations/${orgA.id}/teams/${teamId}`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ name: "Stale team name", expectedVersion: 1 });
      expect(staleTeamUpdate.status).toBe(409);
      expect(staleTeamUpdate.body.error).toMatchObject({
        code: "VERSION_CONFLICT",
        currentVersion: 2,
      });

      const memberTeamPatchDenied = await request(app)
        .patch(`/api/v1/organizations/${orgA.id}/teams/${teamId}`)
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ name: "Member rename", expectedVersion: 2 });
      expect(memberTeamPatchDenied.status).toBe(403);

      const teamLeadRestored = await request(app)
        .patch(`/api/v1/organizations/${orgA.id}/teams/${teamId}`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ leadUserId: pmUser.id, expectedVersion: 2 });
      expect(teamLeadRestored.status).toBe(200);
      expect(teamLeadRestored.body.data.team.version).toBe(3);

      const ownerRemovesTeamMember = await request(app)
        .delete(
          `/api/v1/organizations/${orgA.id}/teams/${teamId}/members/${candidateUser.id}`,
        )
        .set("authorization", `Bearer ${accessToken}`);
      expect(ownerRemovesTeamMember.status).toBe(200);

      const removedTeamMemberAgain = await request(app)
        .delete(
          `/api/v1/organizations/${orgA.id}/teams/${teamId}/members/${candidateUser.id}`,
        )
        .set("authorization", `Bearer ${accessToken}`);
      expect(removedTeamMemberAgain.status).toBe(404);

      const teamDeleted = await request(app)
        .delete(`/api/v1/organizations/${orgA.id}/teams/${teamId}`)
        .set("authorization", `Bearer ${pmAccessToken}`);
      expect(teamDeleted.status).toBe(200);

      const teamsAfterDelete = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/teams`)
        .set("authorization", `Bearer ${accessToken}`);
      expect(teamsAfterDelete.body.data.teams).toEqual([]);

      const memberAnalyticsDenied = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/analytics`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(memberAnalyticsDenied.status).toBe(403);

      const invalidAnalyticsRange = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/analytics?rangeDays=0`)
        .set("authorization", `Bearer ${accessToken}`);
      expect(invalidAnalyticsRange.status).toBe(400);

      const unavailableAnalytics = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/analytics?rangeDays=30`)
        .set("authorization", `Bearer ${accessToken}`);
      expect(unavailableAnalytics.status).toBe(502);
      expect(unavailableAnalytics.body.error.code).toBe(
        "ANALYTICS_UNAVAILABLE",
      );

      const memberNotifications = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/notifications`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(memberNotifications.status).toBe(200);
      expect(memberNotifications.body.data.notifications).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "TASK_ASSIGNED",
            title: "Task assigned to you",
            body: "Ship task workflow",
          }),
        ]),
      );

      const unreadBeforeMention = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/notifications/unread-count`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(unreadBeforeMention.status).toBe(200);
      const unreadCountBeforeMention = unreadBeforeMention.body.data
        .count as number;
      expect(unreadCountBeforeMention).toBeGreaterThan(0);

      const mentionComment = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          body: "@Test Member please review this update",
          mentionUserIds: [member.id],
        });
      expect(mentionComment.status).toBe(201);

      const notificationsAfterMention = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/notifications?unreadOnly=true`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      const mentionNotification =
        notificationsAfterMention.body.data.notifications.find(
          (notification: { type: string }) =>
            notification.type === "TASK_MENTIONED",
        );
      expect(mentionNotification).toMatchObject({
        title: "You were mentioned in a comment",
        body: "@Test Member please review this update",
        readAt: null,
      });

      const ownerMarksMemberNotification = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/notifications/${mentionNotification.id}/read`,
        )
        .set("authorization", `Bearer ${accessToken}`)
        .send({ read: true });
      expect(ownerMarksMemberNotification.status).toBe(404);

      const memberMarksNotification = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/notifications/${mentionNotification.id}/read`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ read: true });
      expect(memberMarksNotification.status).toBe(200);
      expect(
        memberMarksNotification.body.data.notification.readAt,
      ).toBeTruthy();

      const unreadAfterMarkRead = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/notifications/unread-count`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      // The mention added one unread notification and marking it read removed it.
      expect(
        unreadCountBeforeMention - unreadAfterMarkRead.body.data.count,
      ).toBe(0);

      const mentionDelivery = await prisma.notificationDelivery.findFirst({
        where: { notificationId: mentionNotification.id },
      });
      expect(mentionDelivery).not.toBeNull();
      expect(await processNotificationDelivery(mentionDelivery!.id)).toBe(
        "sent",
      );
      expect(await processNotificationDelivery(mentionDelivery!.id)).toBe(
        "already-sent",
      );
      const processedDelivery = await prisma.notificationDelivery.findUnique({
        where: { id: mentionDelivery!.id },
      });
      expect(processedDelivery).toMatchObject({ status: "SENT", attempts: 1 });
      expect(await enqueueNotificationDelivery(mentionDelivery!.id)).toBe(
        false,
      );

      const selfAssignedTask = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ title: "Owner self assigned", assigneeId: owner.id });
      expect(selfAssignedTask.status).toBe(201);
      const selfAssignedTaskId = selfAssignedTask.body.data.task.id as string;
      expect(
        await prisma.notification.count({
          where: {
            organizationId: orgA.id,
            userId: owner.id,
            taskId: selfAssignedTaskId,
          },
        }),
      ).toBe(0);

      const taskReassignedToMember = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}`,
        )
        .set("authorization", `Bearer ${accessToken}`)
        .send({ assigneeId: member.id, expectedVersion: 7 });
      expect(taskReassignedToMember.status).toBe(200);
      expect(taskReassignedToMember.body.data.task.version).toBe(8);

      const assigneeComment = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}/comments`,
        )
        .set("authorization", `Bearer ${accessToken}`)
        .send({ body: "Assignee update without a mention" });
      expect(assigneeComment.status).toBe(201);

      const notificationsAfterAssigneeComment = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/notifications?unreadOnly=true`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(notificationsAfterAssigneeComment.body.data.notifications).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "TASK_ASSIGNED" }),
          expect.objectContaining({
            type: "TASK_COMMENT_ADDED",
            title: "New comment on your task",
          }),
        ]),
      );

      const markAllNotificationsRead = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/notifications/read-all`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(markAllNotificationsRead.status).toBe(200);
      expect(markAllNotificationsRead.body.data.updated).toBeGreaterThan(0);

      const unreadAfterMarkAll = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/notifications/unread-count`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(unreadAfterMarkAll.body.data.count).toBe(0);

      const memberWorkflowsDenied = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/workflows`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(memberWorkflowsDenied.status).toBe(403);

      const invalidWorkflowUser = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/workflows`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          name: "Invalid workflow user",
          event: "TASK_CREATED",
          conditions: {},
          actions: [{ type: "NOTIFY_USER", userId: `missing-user-${suffix}` }],
        });
      expect(invalidWorkflowUser.status).toBe(400);
      expect(invalidWorkflowUser.body.error.code).toBe("INVALID_WORKFLOW_USER");

      const urgentWorkflow = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/workflows`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          name: "Urgent triage",
          event: "TASK_CREATED",
          enabled: true,
          conditions: { priority: "URGENT" },
          actions: [
            { type: "NOTIFY_USER", userId: member.id },
            { type: "SET_TASK_PRIORITY", priority: "HIGH" },
          ],
        });
      expect(urgentWorkflow.status).toBe(201);
      const urgentWorkflowId = urgentWorkflow.body.data.workflow.id as string;
      expect(urgentWorkflow.body.data.workflow).toMatchObject({
        name: "Urgent triage",
        event: "TASK_CREATED",
        enabled: true,
        version: 1,
      });

      const workflowTaskCreated = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ title: "Workflow urgent task", priority: "URGENT" });
      expect(workflowTaskCreated.status).toBe(201);
      const workflowTaskId = workflowTaskCreated.body.data.task.id as string;

      const urgentExecutions = await prisma.workflowExecution.findMany({
        where: { organizationId: orgA.id, ruleId: urgentWorkflowId },
      });
      expect(urgentExecutions).toHaveLength(1);
      expect(urgentExecutions[0]).toMatchObject({
        status: "PENDING",
        sourceId: workflowTaskId,
      });
      expect(await enqueueWorkflowExecution(urgentExecutions[0].id)).toBe(
        false,
      );
      expect(await processWorkflowExecution(urgentExecutions[0].id)).toBe(
        "succeeded",
      );
      expect(await processWorkflowExecution(urgentExecutions[0].id)).toBe(
        "already-succeeded",
      );
      const workflowTaskAfterProcessing = await prisma.task.findUnique({
        where: { id: workflowTaskId },
      });
      expect(workflowTaskAfterProcessing).toMatchObject({
        priority: "HIGH",
        version: 2,
      });
      expect(
        await prisma.notification.count({
          where: {
            organizationId: orgA.id,
            userId: member.id,
            type: "WORKFLOW_NOTIFICATION",
          },
        }),
      ).toBe(1);

      const nonMatchingWorkflowTask = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ title: "Workflow normal task", priority: "NORMAL" });
      expect(nonMatchingWorkflowTask.status).toBe(201);
      expect(
        await prisma.workflowExecution.count({
          where: { organizationId: orgA.id, ruleId: urgentWorkflowId },
        }),
      ).toBe(1);

      const staleWorkflowPatch = await request(app)
        .patch(`/api/v1/organizations/${orgA.id}/workflows/${urgentWorkflowId}`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ name: "Stale workflow", expectedVersion: 99 });
      expect(staleWorkflowPatch.status).toBe(409);

      const doneWorkflow = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/workflows`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          name: "Done ping",
          event: "TASK_STATUS_CHANGED",
          conditions: { toStatus: "DONE" },
          actions: [{ type: "NOTIFY_USER", userId: pmUser.id }],
        });
      expect(doneWorkflow.status).toBe(201);
      const doneWorkflowId = doneWorkflow.body.data.workflow.id as string;

      const workflowTaskStatusChanged = await request(app)
        .patch(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${workflowTaskId}/status`,
        )
        .set("authorization", `Bearer ${accessToken}`)
        .send({ status: "DONE", expectedVersion: 2 });
      expect(workflowTaskStatusChanged.status).toBe(200);

      const doneExecutions = await prisma.workflowExecution.findMany({
        where: { organizationId: orgA.id, ruleId: doneWorkflowId },
      });
      expect(doneExecutions).toHaveLength(1);
      expect(await processWorkflowExecution(doneExecutions[0].id)).toBe(
        "succeeded",
      );
      expect(
        await prisma.notification.count({
          where: {
            organizationId: orgA.id,
            userId: pmUser.id,
            type: "WORKFLOW_NOTIFICATION",
          },
        }),
      ).toBe(1);

      const disabledWorkflow = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/workflows`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          name: "Disabled urgent rule",
          event: "TASK_CREATED",
          enabled: false,
          conditions: { priority: "URGENT" },
          actions: [{ type: "NOTIFY_USER", userId: member.id }],
        });
      expect(disabledWorkflow.status).toBe(201);
      const disabledWorkflowId = disabledWorkflow.body.data.workflow
        .id as string;
      const disabledRuleTask = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ title: "Another workflow urgent task", priority: "URGENT" });
      expect(disabledRuleTask.status).toBe(201);
      expect(
        await prisma.workflowExecution.count({
          where: { organizationId: orgA.id, ruleId: disabledWorkflowId },
        }),
      ).toBe(0);

      const failingWorkflow = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/workflows`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          name: "Assign non-project member",
          event: "TASK_CREATED",
          conditions: { priority: "LOW" },
          actions: [{ type: "ASSIGN_TASK", userId: candidateUser.id }],
        });
      expect(failingWorkflow.status).toBe(201);
      const failingWorkflowId = failingWorkflow.body.data.workflow.id as string;
      const lowPriorityTask = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ title: "Workflow low task", priority: "LOW" });
      expect(lowPriorityTask.status).toBe(201);
      const failingExecution = await prisma.workflowExecution.findFirst({
        where: { organizationId: orgA.id, ruleId: failingWorkflowId },
      });
      expect(failingExecution).not.toBeNull();
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await expect(
          processWorkflowExecution(failingExecution!.id),
        ).rejects.toThrow();
      }
      const deadExecution = await prisma.workflowExecution.findUnique({
        where: { id: failingExecution!.id },
      });
      expect(deadExecution).toMatchObject({ status: "DEAD", attempts: 3 });

      const retryDeadExecution = await request(app)
        .post(
          `/api/v1/organizations/${orgA.id}/workflow-executions/${failingExecution!.id}/retry`,
        )
        .set("authorization", `Bearer ${accessToken}`);
      expect(retryDeadExecution.status).toBe(200);
      expect(retryDeadExecution.body.data.execution).toMatchObject({
        status: "PENDING",
        attempts: 0,
      });

      const crossTenantWorkflows = await request(app)
        .get(`/api/v1/organizations/${orgB.id}/workflows`)
        .set("authorization", `Bearer ${accessToken}`);
      expect(crossTenantWorkflows.status).toBe(404);

      const realtimeTicketResponse = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/realtime-tickets`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(realtimeTicketResponse.status).toBe(201);
      const realtimeTicket = realtimeTicketResponse.body.data.ticket as string;

      const realtimeServer = app.listen(0);
      try {
        const realtimePort = (realtimeServer.address() as { port: number })
          .port;
        const controller = new AbortController();
        const eventsUrl = `http://127.0.0.1:${realtimePort}/api/v1/organizations/${orgA.id}/events?ticket=${encodeURIComponent(realtimeTicket)}`;
        const eventsResponse = await fetch(eventsUrl, {
          signal: controller.signal,
        });
        expect(eventsResponse.status).toBe(200);
        expect(eventsResponse.headers.get("content-type")).toContain(
          "text/event-stream",
        );
        const reader = eventsResponse.body!.getReader();
        await new Promise((resolve) => setTimeout(resolve, 100));
        publishOrganizationEvent(orgA.id, "TASK_UPDATED", {
          projectId,
          taskId,
          actorId: owner.id,
          data: { source: "integration-test" },
        });
        let streamedText = "";
        const deadline = Date.now() + 3000;
        while (
          !streamedText.includes("integration-test") &&
          Date.now() < deadline
        ) {
          try {
            const chunk = await Promise.race([
              reader.read(),
              new Promise<never>((_resolve, reject) =>
                setTimeout(() => reject(new Error("read-timeout")), 500),
              ),
            ]);
            if (chunk.done) break;
            streamedText += new TextDecoder().decode(chunk.value);
          } catch {
            // Keep reading until the deadline; heartbeats are infrequent.
          }
        }
        controller.abort();
        expect(streamedText).toContain("event: TASK_UPDATED");
        expect(streamedText).toContain("integration-test");

        const reusedTicketResponse = await fetch(eventsUrl);
        expect(reusedTicketResponse.status).toBe(401);
      } finally {
        await new Promise<void>((resolve) => {
          realtimeServer.close(() => resolve());
        });
      }

      const emailAssignedTask = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          title: "Email delivery task",
          assigneeId: member.id,
        });
      expect(emailAssignedTask.status).toBe(201);
      const emailTaskId = emailAssignedTask.body.data.task.id as string;
      const emailDelivery = await prisma.notificationDelivery.findFirst({
        where: {
          organizationId: orgA.id,
          channel: "EMAIL",
          notification: { taskId: emailTaskId },
        },
      });
      expect(emailDelivery).not.toBeNull();
      expect(await processNotificationDelivery(emailDelivery!.id)).toBe("sent");
      expect(
        await prisma.notificationDelivery.findUnique({
          where: { id: emailDelivery!.id },
        }),
      ).toMatchObject({ channel: "EMAIL", status: "SENT", attempts: 1 });

      const memberWebhookCreateDenied = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/webhooks`)
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({
          name: "Denied webhook",
          url: "https://example.test/hook",
          events: ["TASK_CREATED"],
        });
      expect(memberWebhookCreateDenied.status).toBe(403);

      const invalidWebhookUrl = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/webhooks`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({
          name: "Invalid webhook",
          url: "ftp://example.test/hook",
          events: ["TASK_CREATED"],
        });
      expect(invalidWebhookUrl.status).toBe(400);

      const capturedWebhooks: {
        headers: Record<string, string | string[] | undefined>;
        body: string;
      }[] = [];
      const webhookReceiver = createServer((req, res) => {
        let body = "";
        req.on("data", (chunk) => {
          body += String(chunk);
        });
        req.on("end", () => {
          capturedWebhooks.push({ headers: req.headers, body });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ received: true }));
        });
      });
      await new Promise<void>((resolve) =>
        webhookReceiver.listen(0, "127.0.0.1", resolve),
      );
      try {
        const webhookPort = (webhookReceiver.address() as { port: number })
          .port;
        const webhookCreated = await request(app)
          .post(`/api/v1/organizations/${orgA.id}/webhooks`)
          .set("authorization", `Bearer ${accessToken}`)
          .send({
            name: "Local task hook",
            url: `http://127.0.0.1:${webhookPort}/hook`,
            events: ["TASK_CREATED"],
            enabled: true,
          });
        expect(webhookCreated.status).toBe(201);
        const webhookId = webhookCreated.body.data.webhook.id as string;
        const webhookSecret = webhookCreated.body.data.secret as string;
        expect(webhookSecret).toBeTruthy();

        const webhookList = await request(app)
          .get(`/api/v1/organizations/${orgA.id}/webhooks`)
          .set("authorization", `Bearer ${accessToken}`);
        expect(webhookList.body.data.webhooks[0].secret).toBeUndefined();
        expect(
          webhookList.body.data.webhooks[0].secretEncrypted,
        ).toBeUndefined();

        const webhookTask = await request(app)
          .post(`/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks`)
          .set("authorization", `Bearer ${accessToken}`)
          .send({ title: "Webhook integration task" });
        expect(webhookTask.status).toBe(201);

        let webhookDelivery = null;
        const deliveryDeadline = Date.now() + 3000;
        while (!webhookDelivery && Date.now() < deliveryDeadline) {
          webhookDelivery = await prisma.webhookDelivery.findFirst({
            where: { organizationId: orgA.id, endpointId: webhookId },
          });
          if (!webhookDelivery)
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        expect(webhookDelivery).not.toBeNull();
        expect(await processWebhookDelivery(webhookDelivery!.id)).toBe("sent");
        expect(capturedWebhooks).toHaveLength(1);
        const captured = capturedWebhooks[0];
        const timestamp = captured.headers["x-worksphere-timestamp"] as string;
        const signature = captured.headers["x-worksphere-signature"] as string;
        const expectedSignature = createHmac("sha256", webhookSecret)
          .update(`${timestamp}.${captured.body}`)
          .digest("hex");
        expect(signature).toBe(`sha256=${expectedSignature}`);
        expect(JSON.parse(captured.body)).toMatchObject({
          event: "TASK_CREATED",
          organizationId: orgA.id,
        });

        const testDeliveryResponse = await request(app)
          .post(`/api/v1/organizations/${orgA.id}/webhooks/${webhookId}/test`)
          .set("authorization", `Bearer ${accessToken}`);
        expect(testDeliveryResponse.status).toBe(201);
        const testDeliveryId = testDeliveryResponse.body.data.delivery
          .id as string;
        expect(await processWebhookDelivery(testDeliveryId)).toBe("sent");
        expect(capturedWebhooks).toHaveLength(2);

        await prisma.webhookDelivery.update({
          where: { id: testDeliveryId },
          data: {
            status: "FAILED",
            attempts: 3,
            responseStatus: 500,
            lastError: "forced failure for retry test",
          },
        });
        const retryResponse = await request(app)
          .post(
            `/api/v1/organizations/${orgA.id}/webhook-deliveries/${testDeliveryId}/retry`,
          )
          .set("authorization", `Bearer ${accessToken}`);
        expect(retryResponse.status).toBe(200);
        expect(retryResponse.body.data.delivery).toMatchObject({
          status: "PENDING",
          attempts: 0,
        });
        expect(await processWebhookDelivery(testDeliveryId)).toBe("sent");
      } finally {
        await new Promise<void>((resolve) => {
          webhookReceiver.close(() => resolve());
        });
      }

      const crossTenantWebhooks = await request(app)
        .get(`/api/v1/organizations/${orgB.id}/webhooks`)
        .set("authorization", `Bearer ${accessToken}`);
      expect(crossTenantWebhooks.status).toBe(404);

      const memberTaskExportCreated = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/exports`)
        .set("authorization", `Bearer ${memberAccessToken}`)
        .send({ type: "TASKS", format: "CSV", filters: {} });
      expect(memberTaskExportCreated.status).toBe(201);
      const memberTaskExportId = memberTaskExportCreated.body.data.exportJob
        .id as string;
      expect(memberTaskExportCreated.body.data.exportJob).toMatchObject({
        type: "TASKS",
        format: "CSV",
        status: "PENDING",
      });

      const pendingExportDownload = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/exports/${memberTaskExportId}/download`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(pendingExportDownload.status).toBe(409);
      expect(pendingExportDownload.body.error.code).toBe("EXPORT_NOT_READY");

      expect(await processExportJob(memberTaskExportId)).toBe("completed");
      expect(await processExportJob(memberTaskExportId)).toBe(
        "already-completed",
      );

      const downloadedTaskExport = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/exports/${memberTaskExportId}/download`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`)
        .buffer(true);
      expect(downloadedTaskExport.status).toBe(200);
      expect(downloadedTaskExport.headers["content-disposition"]).toContain(
        "tasks-export-",
      );
      expect(downloadedTaskExport.text).toContain("Edited task title");

      const ownerActivityExportCreated = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/exports`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ type: "ACTIVITY", format: "JSON", filters: {} });
      expect(ownerActivityExportCreated.status).toBe(201);
      const ownerActivityExportId = ownerActivityExportCreated.body.data
        .exportJob.id as string;
      expect(await processExportJob(ownerActivityExportId)).toBe("completed");

      const downloadedActivityExport = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/exports/${ownerActivityExportId}/download`,
        )
        .set("authorization", `Bearer ${accessToken}`)
        .buffer(true);
      expect(downloadedActivityExport.status).toBe(200);
      const activityExportJson = JSON.parse(downloadedActivityExport.text) as {
        type: string;
        records: unknown[];
      };
      expect(activityExportJson.type).toBe("ACTIVITY");
      expect(activityExportJson.records.length).toBeGreaterThan(0);

      const memberExportsList = await request(app)
        .get(`/api/v1/organizations/${orgA.id}/exports`)
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(memberExportsList.status).toBe(200);
      expect(
        memberExportsList.body.data.exports.map(
          (job: { id: string }) => job.id,
        ),
      ).toContain(memberTaskExportId);
      expect(
        memberExportsList.body.data.exports.map(
          (job: { id: string }) => job.id,
        ),
      ).not.toContain(ownerActivityExportId);

      const invalidExportFormat = await request(app)
        .post(`/api/v1/organizations/${orgA.id}/exports`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ type: "TASKS", format: "XML", filters: {} });
      expect(invalidExportFormat.status).toBe(400);

      const crossTenantExportCreate = await request(app)
        .post(`/api/v1/organizations/${orgB.id}/exports`)
        .set("authorization", `Bearer ${accessToken}`)
        .send({ type: "TASKS", format: "CSV", filters: {} });
      expect(crossTenantExportCreate.status).toBe(404);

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
      await prisma.task.create({
        data: {
          organizationId: orgA.id,
          projectId: privateProject.body.data.project.id,
          parentId: taskId,
          createdById: owner.id,
          title: "Do not disclose cross-project subtask",
          priority: "LOW",
        },
      });
      const taskDetailsAfterPrivateTask = await request(app)
        .get(
          `/api/v1/organizations/${orgA.id}/projects/${projectId}/tasks/${taskId}`,
        )
        .set("authorization", `Bearer ${memberAccessToken}`);
      expect(taskDetailsAfterPrivateTask.status).toBe(200);
      expect(taskDetailsAfterPrivateTask.body.data.task.counts.subtasks).toBe(
        1,
      );
      expect(taskDetailsAfterPrivateTask.body.data.task.subtasks).toEqual([
        expect.objectContaining({ title: "Validate task details" }),
      ]);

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
      await prisma.auditLog.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.invitation.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.teamMembership.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.team.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.notificationDelivery.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.notification.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.workflowExecution.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.workflowRule.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.webhookDelivery.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.webhookEndpoint.deleteMany({
        where: { organizationId: { in: [orgA.id, orgB.id] } },
      });
      await prisma.exportJob.deleteMany({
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
        where: {
          organizationId: { in: [orgA.id, orgB.id] },
          parentId: { not: null },
        },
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

  it("organization settings are owner-managed and audit logs are role-scoped", async () => {
    const suffix = randomUUID();
    const password = "integration-only-password-2026";
    const passwordHash = await hashPassword(password);
    const organization = await prisma.organization.create({
      data: {
        name: `Settings Tenant ${suffix}`,
        slug: `settings-tenant-${suffix}`,
      },
    });
    const otherOrganization = await prisma.organization.create({
      data: {
        name: `Settings Other Tenant ${suffix}`,
        slug: `settings-other-tenant-${suffix}`,
      },
    });
    const owner = await prisma.user.create({
      data: {
        email: `settings-owner-${suffix}@example.test`,
        name: "Settings Owner",
        passwordHash,
      },
    });
    const auditor = await prisma.user.create({
      data: {
        email: `settings-auditor-${suffix}@example.test`,
        name: "Settings Auditor",
        passwordHash,
      },
    });
    const member = await prisma.user.create({
      data: {
        email: `settings-member-${suffix}@example.test`,
        name: "Settings Member",
        passwordHash,
      },
    });

    async function loginToken(email: string): Promise<string> {
      const login = await request(app)
        .post("/api/v1/auth/login")
        .send({ email, password });
      expect(login.status).toBe(200);
      return login.body.data.accessToken as string;
    }

    try {
      await prisma.membership.createMany({
        data: [
          {
            organizationId: organization.id,
            userId: owner.id,
            role: OrganizationRole.OWNER,
            status: MembershipStatus.ACTIVE,
          },
          {
            organizationId: organization.id,
            userId: auditor.id,
            role: OrganizationRole.AUDITOR,
            status: MembershipStatus.ACTIVE,
          },
          {
            organizationId: organization.id,
            userId: member.id,
            role: OrganizationRole.TEAM_MEMBER,
            status: MembershipStatus.ACTIVE,
          },
        ],
      });
      const ownerToken = await loginToken(owner.email);
      const auditorToken = await loginToken(auditor.email);
      const memberToken = await loginToken(member.email);

      const memberView = await request(app)
        .get(`/api/v1/organizations/${organization.id}/settings`)
        .set("authorization", `Bearer ${memberToken}`);
      expect(memberView.status).toBe(200);
      expect(memberView.body.data.organization.name).toBe(organization.name);
      expect(memberView.body.data.organization.counts.members).toBe(3);
      expect(memberView.body.data.canManageSettings).toBe(false);

      const memberPatch = await request(app)
        .patch(`/api/v1/organizations/${organization.id}/settings`)
        .set("authorization", `Bearer ${memberToken}`)
        .send({ name: "Member Rename Attempt" });
      expect(memberPatch.status).toBe(403);

      const invalidPatch = await request(app)
        .patch(`/api/v1/organizations/${organization.id}/settings`)
        .set("authorization", `Bearer ${ownerToken}`)
        .send({ name: "   " });
      expect(invalidPatch.status).toBe(400);

      const renamed = `Renamed Workspace ${suffix}`;
      const ownerPatch = await request(app)
        .patch(`/api/v1/organizations/${organization.id}/settings`)
        .set("authorization", `Bearer ${ownerToken}`)
        .send({ name: renamed });
      expect(ownerPatch.status).toBe(200);
      expect(ownerPatch.body.data.organization.name).toBe(renamed);
      expect(ownerPatch.body.data.canManageSettings).toBe(true);

      const crossTenant = await request(app)
        .get(`/api/v1/organizations/${otherOrganization.id}/settings`)
        .set("authorization", `Bearer ${ownerToken}`);
      expect([403, 404]).toContain(crossTenant.status);

      const memberAudit = await request(app)
        .get(`/api/v1/organizations/${organization.id}/audit-logs`)
        .set("authorization", `Bearer ${memberToken}`);
      expect(memberAudit.status).toBe(403);

      const ownerAudit = await request(app)
        .get(`/api/v1/organizations/${organization.id}/audit-logs`)
        .set("authorization", `Bearer ${ownerToken}`);
      expect(ownerAudit.status).toBe(200);
      expect(ownerAudit.body.data.auditLogs).toContainEqual(
        expect.objectContaining({
          action: "ORGANIZATION_SETTINGS_UPDATED",
          targetType: "Organization",
          targetId: organization.id,
          actor: expect.objectContaining({ email: owner.email }),
        }),
      );

      const auditorAudit = await request(app)
        .get(
          `/api/v1/organizations/${organization.id}/audit-logs?action=ORGANIZATION_SETTINGS_UPDATED`,
        )
        .set("authorization", `Bearer ${auditorToken}`);
      expect(auditorAudit.status).toBe(200);
      expect(auditorAudit.body.data.auditLogs.length).toBeGreaterThan(0);
    } finally {
      await prisma.auditLog.deleteMany({
        where: { organizationId: organization.id },
      });
      await prisma.authSession.deleteMany({
        where: { userId: { in: [owner.id, auditor.id, member.id] } },
      });
      await prisma.membership.deleteMany({
        where: { organizationId: organization.id },
      });
      await prisma.organization.deleteMany({
        where: { id: { in: [organization.id, otherOrganization.id] } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: [owner.id, auditor.id, member.id] } },
      });
    }
  });
});
