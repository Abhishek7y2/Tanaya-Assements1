import { randomUUID } from "node:crypto";
import {
  MembershipStatus,
  OrganizationRole,
  PlatformRole,
  PrismaClient,
} from "@prisma/client";
import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { app } from "../../src/app.js";
import { hashPassword } from "../../src/security/password.js";

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
if (!testDatabaseUrl)
  throw new Error(
    "TEST_DATABASE_URL is required for platform admin integration tests.",
  );

const prisma = new PrismaClient({
  datasources: { db: { url: testDatabaseUrl } },
});

describe("platform administrator authorization", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("requires PLATFORM_ADMIN, manages organization lifecycle, and audits changes", async () => {
    const suffix = randomUUID();
    const password = "integration-only-password-2026";
    const passwordHash = await hashPassword(password);
    const organization = await prisma.organization.create({
      data: {
        name: `Platform Tenant ${suffix}`,
        slug: `platform-tenant-${suffix}`,
      },
    });
    const admin = await prisma.user.create({
      data: {
        email: `platform-admin-${suffix}@example.test`,
        name: "Platform Admin",
        passwordHash,
        platformRole: PlatformRole.PLATFORM_ADMIN,
      },
    });
    const owner = await prisma.user.create({
      data: {
        email: `platform-owner-${suffix}@example.test`,
        name: "Platform Tenant Owner",
        passwordHash,
      },
    });
    const auditor = await prisma.user.create({
      data: {
        email: `platform-auditor-${suffix}@example.test`,
        name: "Platform Tenant Auditor",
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
        ],
      });
      const adminToken = await loginToken(admin.email);
      const ownerToken = await loginToken(owner.email);
      const auditorToken = await loginToken(auditor.email);

      const unauthenticated = await request(app).get(
        "/api/v1/platform/overview",
      );
      expect(unauthenticated.status).toBe(401);

      // Organization OWNER is not a platform administrator.
      const ownerOverview = await request(app)
        .get("/api/v1/platform/overview")
        .set("authorization", `Bearer ${ownerToken}`);
      expect(ownerOverview.status).toBe(403);
      expect(ownerOverview.body.error.code).toBe("PLATFORM_ADMIN_REQUIRED");

      const auditorOverview = await request(app)
        .get("/api/v1/platform/overview")
        .set("authorization", `Bearer ${auditorToken}`);
      expect(auditorOverview.status).toBe(403);

      const overview = await request(app)
        .get("/api/v1/platform/overview")
        .set("authorization", `Bearer ${adminToken}`);
      expect(overview.status).toBe(200);
      expect(overview.body.data.organizations.total).toBeGreaterThanOrEqual(1);
      expect(overview.body.data.organizations.active).toBeGreaterThanOrEqual(1);
      expect(overview.body.data.users.total).toBeGreaterThanOrEqual(3);

      const list = await request(app)
        .get("/api/v1/platform/organizations")
        .set("authorization", `Bearer ${adminToken}`);
      expect(list.status).toBe(200);
      expect(list.body.data.organizations).toContainEqual(
        expect.objectContaining({
          id: organization.id,
          status: "ACTIVE",
          owner: expect.objectContaining({ email: owner.email }),
        }),
      );

      const invalidStatus = await request(app)
        .patch(`/api/v1/platform/organizations/${organization.id}/status`)
        .set("authorization", `Bearer ${adminToken}`)
        .send({ status: "ARCHIVED" });
      expect(invalidStatus.status).toBe(400);

      const ownerPatch = await request(app)
        .patch(`/api/v1/platform/organizations/${organization.id}/status`)
        .set("authorization", `Bearer ${ownerToken}`)
        .send({ status: "SUSPENDED" });
      expect(ownerPatch.status).toBe(403);

      const suspended = await request(app)
        .patch(`/api/v1/platform/organizations/${organization.id}/status`)
        .set("authorization", `Bearer ${adminToken}`)
        .send({ status: "SUSPENDED" });
      expect(suspended.status).toBe(200);
      expect(suspended.body.data.organization.status).toBe("SUSPENDED");

      // Suspended organizations are inaccessible to their own members.
      const blocked = await request(app)
        .get(`/api/v1/organizations/${organization.id}/projects`)
        .set("authorization", `Bearer ${ownerToken}`);
      expect(blocked.status).toBe(404);

      const auditRows = await prisma.auditLog.findMany({
        where: {
          organizationId: organization.id,
          action: "PLATFORM_ORGANIZATION_STATUS_CHANGED",
        },
      });
      expect(auditRows).toHaveLength(1);
      expect(auditRows[0]?.actorId).toBe(admin.id);

      const reactivated = await request(app)
        .patch(`/api/v1/platform/organizations/${organization.id}/status`)
        .set("authorization", `Bearer ${adminToken}`)
        .send({ status: "ACTIVE" });
      expect(reactivated.status).toBe(200);

      const restored = await request(app)
        .get(`/api/v1/organizations/${organization.id}/projects`)
        .set("authorization", `Bearer ${ownerToken}`);
      expect(restored.status).toBe(200);
    } finally {
      await prisma.auditLog.deleteMany({
        where: { organizationId: organization.id },
      });
      await prisma.authSession.deleteMany({
        where: { userId: { in: [admin.id, owner.id, auditor.id] } },
      });
      await prisma.membership.deleteMany({
        where: { organizationId: organization.id },
      });
      await prisma.organization.delete({
        where: { id: organization.id },
      });
      await prisma.user.deleteMany({
        where: { id: { in: [admin.id, owner.id, auditor.id] } },
      });
    }
  });
});
