import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import { OrganizationRole, PrismaClient } from "@prisma/client";
import { app } from "../../src/app.js";
import { prisma as apiPrisma } from "../../src/db/prisma.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

if (!testDatabaseUrl) {
  throw new Error(
    "Set TEST_DATABASE_URL to an isolated local test database before running integration tests.",
  );
}

const prisma = new PrismaClient({
  datasources: { db: { url: testDatabaseUrl } },
});

describe("PostgreSQL tenant constraints", () => {
  afterAll(async () => {
    await prisma.$disconnect();
    await apiPrisma.$disconnect();
  });

  it("reports readiness only when PostgreSQL can answer queries", async () => {
    const response = await request(app).get("/api/v1/health/ready");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: { status: "ready" } });
  });

  it("rejects task links to another tenant's project or membership", async () => {
    const suffix = randomUUID();
    const organizationA = await prisma.organization.create({
      data: { name: `Tenant A ${suffix}`, slug: `tenant-a-${suffix}` },
    });
    const organizationB = await prisma.organization.create({
      data: { name: `Tenant B ${suffix}`, slug: `tenant-b-${suffix}` },
    });
    const userA = await prisma.user.create({
      data: {
        email: `user-a-${suffix}@example.test`,
        name: "Tenant A User",
        passwordHash: "test-only",
      },
    });
    const userB = await prisma.user.create({
      data: {
        email: `user-b-${suffix}@example.test`,
        name: "Tenant B User",
        passwordHash: "test-only",
      },
    });

    try {
      await prisma.membership.create({
        data: {
          organizationId: organizationA.id,
          userId: userA.id,
          role: OrganizationRole.TEAM_MEMBER,
        },
      });
      await prisma.membership.create({
        data: {
          organizationId: organizationB.id,
          userId: userB.id,
          role: OrganizationRole.TEAM_MEMBER,
        },
      });
      const projectA = await prisma.project.create({
        data: {
          organizationId: organizationA.id,
          name: "Tenant A project",
          createdById: userA.id,
        },
      });

      await expect(
        prisma.task.create({
          data: {
            organizationId: organizationB.id,
            projectId: projectA.id,
            createdById: userB.id,
            title: "Cross-tenant project link",
          },
        }),
      ).rejects.toMatchObject({ code: "P2003" });

      await expect(
        prisma.task.create({
          data: {
            organizationId: organizationA.id,
            projectId: projectA.id,
            assigneeId: userB.id,
            createdById: userA.id,
            title: "Cross-tenant assignee link",
          },
        }),
      ).rejects.toMatchObject({ code: "P2003" });

      await expect(
        prisma.task.create({
          data: {
            organizationId: organizationA.id,
            projectId: projectA.id,
            createdById: userA.id,
            title: "Invalid version",
            version: 0,
          },
        }),
      ).rejects.toThrow();
    } finally {
      await prisma.project.deleteMany({
        where: { organizationId: organizationA.id },
      });
      await prisma.membership.deleteMany({
        where: { organizationId: { in: [organizationA.id, organizationB.id] } },
      });
      await prisma.organization.deleteMany({
        where: { id: { in: [organizationA.id, organizationB.id] } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: [userA.id, userB.id] } },
      });
    }
  });
});
