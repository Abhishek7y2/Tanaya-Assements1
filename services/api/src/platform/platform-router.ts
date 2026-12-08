import { OrganizationRole, OrganizationStatus } from "@prisma/client";
import { Router, type Request, type Response } from "express";
import { prisma } from "../db/prisma.js";
import {
  requireAuth,
  requirePlatformAdmin,
  type AuthContext,
} from "../auth/auth-middleware.js";

export const platformRouter = Router();

const MANAGEABLE_STATUSES: OrganizationStatus[] = [
  OrganizationStatus.ACTIVE,
  OrganizationStatus.SUSPENDED,
];

function param(req: Request, name: string): string {
  const value = req.params[name];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
) {
  res.status(status).json({
    error: { code, message, requestId: res.locals.requestId },
  });
}

function parsePaging(req: Request, res: Response) {
  const limitRaw = req.query.limit;
  const offsetRaw = req.query.offset;
  let limit = 50;
  let offset = 0;
  if (limitRaw !== undefined) {
    const parsed = Number(limitRaw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
      sendError(
        res,
        400,
        "PLATFORM_QUERY_INVALID",
        "Limit must be an integer between 1 and 200.",
      );
      return null;
    }
    limit = parsed;
  }
  if (offsetRaw !== undefined) {
    const parsed = Number(offsetRaw);
    if (!Number.isInteger(parsed) || parsed < 0) {
      sendError(
        res,
        400,
        "PLATFORM_QUERY_INVALID",
        "Offset must be a non-negative integer.",
      );
      return null;
    }
    offset = parsed;
  }
  return { limit, offset };
}

const organizationListSelect = {
  id: true,
  name: true,
  slug: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  _count: {
    select: { memberships: true, projects: true, teams: true },
  },
  memberships: {
    where: { role: OrganizationRole.OWNER },
    take: 1,
    select: {
      user: { select: { id: true, name: true, email: true } },
    },
  },
} as const;

platformRouter.get(
  "/overview",
  requireAuth,
  requirePlatformAdmin,
  async (_req, res) => {
    const [byStatus, userCount, projectCount] = await Promise.all([
      prisma.organization.groupBy({
        by: ["status"],
        _count: { _all: true },
      }),
      prisma.user.count(),
      prisma.project.count(),
    ]);
    const organizations = {
      total: 0,
      active: 0,
      suspended: 0,
    };
    for (const row of byStatus) {
      organizations.total += row._count._all;
      if (row.status === OrganizationStatus.ACTIVE) {
        organizations.active = row._count._all;
      }
      if (row.status === OrganizationStatus.SUSPENDED) {
        organizations.suspended = row._count._all;
      }
    }
    res.status(200).json({
      data: {
        organizations,
        users: { total: userCount },
        projects: { total: projectCount },
      },
    });
  },
);

platformRouter.get(
  "/organizations",
  requireAuth,
  requirePlatformAdmin,
  async (req, res) => {
    const paging = parsePaging(req, res);
    if (!paging) return;
    const statusRaw = req.query.status;
    let status: OrganizationStatus | undefined;
    if (statusRaw !== undefined) {
      if (
        typeof statusRaw !== "string" ||
        !MANAGEABLE_STATUSES.includes(statusRaw as OrganizationStatus)
      ) {
        sendError(
          res,
          400,
          "PLATFORM_QUERY_INVALID",
          "Status filter must be ACTIVE or SUSPENDED.",
        );
        return;
      }
      status = statusRaw as OrganizationStatus;
    }
    const organizations = await prisma.organization.findMany({
      where: status ? { status } : {},
      select: organizationListSelect,
      orderBy: { createdAt: "desc" },
      take: paging.limit,
      skip: paging.offset,
    });
    res.status(200).json({
      data: {
        organizations: organizations.map((organization) => ({
          id: organization.id,
          name: organization.name,
          slug: organization.slug,
          status: organization.status,
          createdAt: organization.createdAt,
          updatedAt: organization.updatedAt,
          counts: {
            members: organization._count.memberships,
            projects: organization._count.projects,
            teams: organization._count.teams,
          },
          owner: organization.memberships[0]?.user ?? null,
        })),
      },
    });
  },
);

platformRouter.get(
  "/organizations/:organizationId",
  requireAuth,
  requirePlatformAdmin,
  async (req, res) => {
    const organization = await prisma.organization.findFirst({
      where: { id: param(req, "organizationId") },
      select: {
        ...organizationListSelect,
        _count: {
          select: {
            memberships: true,
            projects: true,
            teams: true,
            tasks: true,
          },
        },
      },
    });
    if (!organization) {
      sendError(
        res,
        404,
        "PLATFORM_ORGANIZATION_NOT_FOUND",
        "The requested organization was not found.",
      );
      return;
    }
    res.status(200).json({
      data: {
        organization: {
          id: organization.id,
          name: organization.name,
          slug: organization.slug,
          status: organization.status,
          createdAt: organization.createdAt,
          updatedAt: organization.updatedAt,
          counts: {
            members: organization._count.memberships,
            projects: organization._count.projects,
            teams: organization._count.teams,
            tasks: organization._count.tasks,
          },
          owner: organization.memberships[0]?.user ?? null,
        },
      },
    });
  },
);

platformRouter.patch(
  "/organizations/:organizationId/status",
  requireAuth,
  requirePlatformAdmin,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const body: unknown = req.body;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      sendError(
        res,
        400,
        "PLATFORM_STATUS_INVALID",
        "Status payload must be an object.",
      );
      return;
    }
    const payload = body as Record<string, unknown>;
    if (Object.keys(payload).some((field) => field !== "status")) {
      sendError(
        res,
        400,
        "PLATFORM_STATUS_INVALID",
        "Only the organization status can be updated here.",
      );
      return;
    }
    const status = payload.status;
    if (
      typeof status !== "string" ||
      !MANAGEABLE_STATUSES.includes(status as OrganizationStatus)
    ) {
      sendError(
        res,
        400,
        "PLATFORM_STATUS_INVALID",
        "Status must be ACTIVE or SUSPENDED.",
      );
      return;
    }
    const nextStatus = status as OrganizationStatus;

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.organization.findFirst({
        where: { id: organizationId },
        select: { id: true, name: true, slug: true, status: true },
      });
      if (!current) return { kind: "not-found" as const };
      const updated = await tx.organization.update({
        where: { id: organizationId },
        data: { status: nextStatus },
        select: {
          id: true,
          name: true,
          slug: true,
          status: true,
          updatedAt: true,
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: "PLATFORM_ORGANIZATION_STATUS_CHANGED",
          targetType: "Organization",
          targetId: organizationId,
          requestId: res.locals.requestId,
          details: {
            previousStatus: current.status,
            status: nextStatus,
          },
        },
      });
      return { kind: "updated" as const, organization: updated };
    });

    if (result.kind === "not-found") {
      sendError(
        res,
        404,
        "PLATFORM_ORGANIZATION_NOT_FOUND",
        "The requested organization was not found.",
      );
      return;
    }
    res.status(200).json({ data: { organization: result.organization } });
  },
);
