import { OrganizationRole } from "@prisma/client";
import { Router, type Request, type Response } from "express";
import { prisma } from "../db/prisma.js";
import {
  requireAuth,
  requireOrganization,
  requireOrganizationRole,
  type AuthContext,
} from "../auth/auth-middleware.js";

export const organizationSettingsRouter = Router();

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

async function loadSettings(
  organizationId: string,
  role: OrganizationRole | undefined,
) {
  const organization = await prisma.organization.findFirst({
    where: { id: organizationId },
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      _count: {
        select: { memberships: true, projects: true, teams: true },
      },
    },
  });
  if (!organization) return null;
  return {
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
      },
    },
    role,
    canManageSettings: role === OrganizationRole.OWNER,
  };
}

organizationSettingsRouter.get(
  "/:organizationId/settings",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const settings = await loadSettings(
      param(req, "organizationId"),
      auth.organizationRole,
    );
    if (!settings) {
      sendError(
        res,
        404,
        "ORGANIZATION_NOT_FOUND",
        "The requested organization was not found.",
      );
      return;
    }
    res.status(200).json({ data: settings });
  },
);

organizationSettingsRouter.patch(
  "/:organizationId/settings",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(OrganizationRole.OWNER),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const body: unknown = req.body;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      sendError(
        res,
        400,
        "ORGANIZATION_SETTINGS_INVALID",
        "Settings payload must be an object.",
      );
      return;
    }
    const payload = body as Record<string, unknown>;
    if (Object.keys(payload).some((field) => field !== "name")) {
      sendError(
        res,
        400,
        "ORGANIZATION_SETTINGS_INVALID",
        "Only the organization name can be updated here.",
      );
      return;
    }
    const name = typeof payload.name === "string" ? payload.name.trim() : "";
    if (!name || name.length > 120) {
      sendError(
        res,
        400,
        "ORGANIZATION_SETTINGS_INVALID",
        "Organization name must be between 1 and 120 characters.",
      );
      return;
    }

    const updated = await prisma.$transaction(async (tx) => {
      const organization = await tx.organization.update({
        where: { id: organizationId },
        data: { name },
        select: { id: true, name: true },
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: "ORGANIZATION_SETTINGS_UPDATED",
          targetType: "Organization",
          targetId: organization.id,
          requestId: res.locals.requestId,
          details: { name: organization.name },
        },
      });
      return organization;
    });

    const settings = await loadSettings(organizationId, auth.organizationRole);
    res.status(200).json({ data: settings ?? { organization: updated } });
  },
);

organizationSettingsRouter.get(
  "/:organizationId/audit-logs",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(OrganizationRole.OWNER, OrganizationRole.AUDITOR),
  async (req, res) => {
    const organizationId = param(req, "organizationId");
    const limitRaw = req.query.limit;
    const actionRaw = req.query.action;
    let limit = 100;
    if (limitRaw !== undefined) {
      const parsed = Number(limitRaw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
        sendError(
          res,
          400,
          "AUDIT_LOG_INVALID",
          "Limit must be an integer between 1 and 200.",
        );
        return;
      }
      limit = parsed;
    }
    let action: string | undefined;
    if (actionRaw !== undefined) {
      if (typeof actionRaw !== "string" || actionRaw.length > 80) {
        sendError(
          res,
          400,
          "AUDIT_LOG_INVALID",
          "Action filter must be a short string.",
        );
        return;
      }
      action = actionRaw.trim() || undefined;
    }

    const auditLogs = await prisma.auditLog.findMany({
      where: {
        organizationId,
        ...(action ? { action } : {}),
      },
      select: {
        id: true,
        action: true,
        targetType: true,
        targetId: true,
        requestId: true,
        details: true,
        createdAt: true,
        actor: { select: { id: true, name: true, email: true } },
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    res.status(200).json({ data: { auditLogs } });
  },
);
