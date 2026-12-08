import { randomUUID } from "node:crypto";
import {
  MembershipStatus,
  OrganizationRole,
  PrismaClient,
  ProjectAccessRole,
  TaskPriority,
} from "@prisma/client";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../../src/app.js";
import { hashPassword } from "../../src/security/password.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl)
  throw new Error(
    "TEST_DATABASE_URL is required for concurrency integration tests.",
  );

const prisma = new PrismaClient({
  datasources: { db: { url: testDatabaseUrl } },
});

describe("task update concurrency capstone", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("lets exactly one of two simultaneous status updates win and preserves activity", async () => {
    const suffix = randomUUID();
    const password = "integration-only-password-2026";
    const passwordHash = await hashPassword(password);
    const organization = await prisma.organization.create({
      data: {
        name: `Concurrency Tenant ${suffix}`,
        slug: `concurrency-tenant-${suffix}`,
      },
    });
    const owner = await prisma.user.create({
      data: {
        email: `concurrency-owner-${suffix}@example.test`,
        name: "Concurrency Owner",
        passwordHash,
      },
    });
    const manager = await prisma.user.create({
      data: {
        email: `concurrency-manager-${suffix}@example.test`,
        name: "Concurrency Manager",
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
            userId: manager.id,
            role: OrganizationRole.PROJECT_MANAGER,
            status: MembershipStatus.ACTIVE,
          },
        ],
      });
      const project = await prisma.project.create({
        data: {
          organizationId: organization.id,
          name: "Concurrency Project",
          createdById: owner.id,
        },
      });
      await prisma.projectMembership.createMany({
        data: [
          {
            organizationId: organization.id,
            projectId: project.id,
            userId: owner.id,
            accessRole: ProjectAccessRole.MANAGER,
          },
          {
            organizationId: organization.id,
            projectId: project.id,
            userId: manager.id,
            accessRole: ProjectAccessRole.MANAGER,
          },
        ],
      });
      const task = await prisma.task.create({
        data: {
          organizationId: organization.id,
          projectId: project.id,
          createdById: owner.id,
          title: "Capstone task",
          priority: TaskPriority.NORMAL,
        },
      });
      const ownerToken = await loginToken(owner.email);
      const managerToken = await loginToken(manager.email);

      const url = `/api/v1/organizations/${organization.id}/projects/${project.id}/tasks/${task.id}/status`;
      const payload = { status: "DONE", expectedVersion: task.version };
      const [ownerResult, managerResult] = await Promise.all([
        request(app)
          .patch(url)
          .set("authorization", `Bearer ${ownerToken}`)
          .send(payload),
        request(app)
          .patch(url)
          .set("authorization", `Bearer ${managerToken}`)
          .send(payload),
      ]);

      const statuses = [ownerResult.status, managerResult.status].sort(
        (a, b) => a - b,
      );
      expect(statuses).toEqual([200, 409]);

      const finalTask = await prisma.task.findUniqueOrThrow({
        where: { id: task.id },
        select: { status: true, version: true },
      });
      expect(finalTask.status).toBe("DONE");
      expect(finalTask.version).toBe(task.version + 1);

      const activityCount = await prisma.activityEvent.count({
        where: { organizationId: organization.id, taskId: task.id },
      });
      expect(activityCount).toBe(1);

      const staleRetry = await request(app)
        .patch(url)
        .set("authorization", `Bearer ${ownerToken}`)
        .send(payload);
      expect(staleRetry.status).toBe(409);
      expect(staleRetry.body.error.code).toBe("VERSION_CONFLICT");
    } finally {
      await prisma.activityEvent.deleteMany({
        where: { organizationId: organization.id },
      });
      await prisma.auditLog.deleteMany({
        where: { organizationId: organization.id },
      });
      await prisma.notificationDelivery.deleteMany({
        where: { organizationId: organization.id },
      });
      await prisma.notification.deleteMany({
        where: { organizationId: organization.id },
      });
      await prisma.authSession.deleteMany({
        where: { userId: { in: [owner.id, manager.id] } },
      });
      await prisma.task.deleteMany({
        where: { organizationId: organization.id },
      });
      await prisma.projectMembership.deleteMany({
        where: { organizationId: organization.id },
      });
      await prisma.project.deleteMany({
        where: { organizationId: organization.id },
      });
      await prisma.membership.deleteMany({
        where: { organizationId: organization.id },
      });
      await prisma.organization.delete({
        where: { id: organization.id },
      });
      await prisma.user.deleteMany({
        where: { id: { in: [owner.id, manager.id] } },
      });
    }
  });
});
