import { MembershipStatus, OrganizationRole } from "@prisma/client";
import { Router, type Request, type Response } from "express";
import { prisma } from "../db/prisma.js";
import {
  requireAuth,
  requireOrganization,
  requireOrganizationRole,
  type AuthContext,
} from "../auth/auth-middleware.js";

export const organizationTeamsRouter = Router();

function param(req: Request, name: string): string {
  const value = req.params[name];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function canManageTeams(auth: AuthContext): boolean {
  return (
    auth.organizationRole === OrganizationRole.OWNER ||
    auth.organizationRole === OrganizationRole.PROJECT_MANAGER
  );
}

function sendTeamNotFound(res: Response) {
  res.status(404).json({
    error: {
      code: "TEAM_NOT_FOUND",
      message: "The requested team was not found in this organization.",
      requestId: res.locals.requestId,
    },
  });
}

interface TeamPayload {
  name?: string;
  description?: string | null;
  leadUserId?: string | null;
  memberUserIds?: string[];
  expectedVersion?: number;
}

function parseTeamPayload(
  value: unknown,
  isCreate: boolean,
): TeamPayload | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const payload = value as Record<string, unknown>;
  const allowedFields = isCreate
    ? ["name", "description", "leadUserId", "memberUserIds"]
    : ["name", "description", "leadUserId", "expectedVersion"];
  if (Object.keys(payload).some((field) => !allowedFields.includes(field)))
    return null;

  const parsed: TeamPayload = {};
  if ("name" in payload) {
    if (typeof payload.name !== "string") return null;
    const name = payload.name.trim();
    if (!name || name.length > 120) return null;
    parsed.name = name;
  } else if (isCreate) {
    return null;
  }
  if ("description" in payload) {
    if (payload.description === null || payload.description === "") {
      parsed.description = null;
    } else if (typeof payload.description === "string") {
      const description = payload.description.trim();
      if (description.length > 2000) return null;
      parsed.description = description || null;
    } else {
      return null;
    }
  }
  if ("leadUserId" in payload) {
    if (payload.leadUserId === null || payload.leadUserId === "") {
      parsed.leadUserId = null;
    } else if (
      typeof payload.leadUserId === "string" &&
      payload.leadUserId.trim()
    ) {
      parsed.leadUserId = payload.leadUserId.trim();
    } else {
      return null;
    }
  }
  if ("memberUserIds" in payload) {
    if (!Array.isArray(payload.memberUserIds)) return null;
    if (payload.memberUserIds.length > 200) return null;
    const memberUserIds: string[] = [];
    for (const userId of payload.memberUserIds) {
      if (typeof userId !== "string" || !userId.trim()) return null;
      const trimmed = userId.trim();
      if (!memberUserIds.includes(trimmed)) memberUserIds.push(trimmed);
    }
    parsed.memberUserIds = memberUserIds;
  }
  if (!isCreate) {
    const expectedVersion = payload.expectedVersion;
    if (
      typeof expectedVersion !== "number" ||
      !Number.isSafeInteger(expectedVersion) ||
      expectedVersion < 1
    )
      return null;
    parsed.expectedVersion = expectedVersion;
    if (
      !("name" in payload) &&
      !("description" in payload) &&
      !("leadUserId" in payload)
    )
      return null;
  }
  return parsed;
}

const teamSelect = {
  id: true,
  name: true,
  description: true,
  leadUserId: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  lead: {
    select: {
      user: { select: { id: true, name: true, email: true } },
    },
  },
  members: {
    orderBy: { createdAt: "asc" },
    select: {
      userId: true,
      createdAt: true,
      member: {
        select: {
          user: { select: { id: true, name: true, email: true } },
        },
      },
    },
  },
} as const;

function shapeTeam(team: {
  id: string;
  name: string;
  description: string | null;
  leadUserId: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  lead: {
    user: { id: string; name: string; email: string };
  } | null;
  members: {
    userId: string;
    createdAt: Date;
    member: {
      user: { id: string; name: string; email: string };
    };
  }[];
}) {
  return {
    id: team.id,
    name: team.name,
    description: team.description,
    leadUserId: team.leadUserId,
    version: team.version,
    createdAt: team.createdAt,
    updatedAt: team.updatedAt,
    lead: team.lead?.user ?? null,
    members: team.members.map((membership) => ({
      userId: membership.userId,
      joinedAt: membership.createdAt,
      user: membership.member.user,
    })),
    counts: { members: team.members.length },
  };
}

async function eligibleOrganizationMembers(
  organizationId: string,
  excludeUserIds: string[],
) {
  const memberships = await prisma.membership.findMany({
    where: {
      organizationId,
      status: MembershipStatus.ACTIVE,
      userId: { notIn: excludeUserIds },
    },
    orderBy: { user: { name: "asc" } },
    select: {
      role: true,
      user: { select: { id: true, name: true, email: true } },
    },
  });
  return memberships.map(({ role, user }) => ({ ...user, role }));
}

organizationTeamsRouter.get(
  "/:organizationId/teams",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const teams = await prisma.team.findMany({
      where: { organizationId },
      orderBy: { name: "asc" },
      select: teamSelect,
    });
    res.status(200).json({
      data: {
        teams: teams.map(shapeTeam),
        eligibleMembers: canManageTeams(auth)
          ? await eligibleOrganizationMembers(organizationId, [])
          : [],
        canManage: canManageTeams(auth),
      },
    });
  },
);

organizationTeamsRouter.get(
  "/:organizationId/teams/:teamId",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const teamId = param(req, "teamId");
    const team = await prisma.team.findFirst({
      where: { id: teamId, organizationId },
      select: teamSelect,
    });
    if (!team) return sendTeamNotFound(res);
    res.status(200).json({
      data: {
        team: shapeTeam(team),
        eligibleMembers: canManageTeams(auth)
          ? await eligibleOrganizationMembers(
              organizationId,
              team.members.map(({ userId }) => userId),
            )
          : [],
        canManage: canManageTeams(auth),
      },
    });
  },
);

organizationTeamsRouter.post(
  "/:organizationId/teams",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const payload = parseTeamPayload(req.body, true);
    if (!payload || !payload.name) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide a team name up to 120 characters, optional description, lead, and member user IDs.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const memberUserIds = [
      ...new Set([
        ...(payload.memberUserIds ?? []),
        ...(payload.leadUserId ? [payload.leadUserId] : []),
      ]),
    ];
    const result = await prisma.$transaction(async (tx) => {
      const duplicate = await tx.team.findFirst({
        where: {
          organizationId,
          name: { equals: payload.name!, mode: "insensitive" },
        },
        select: { id: true },
      });
      if (duplicate) return { kind: "duplicate" as const };

      if (memberUserIds.length) {
        const memberships = await tx.membership.findMany({
          where: {
            organizationId,
            userId: { in: memberUserIds },
            status: MembershipStatus.ACTIVE,
          },
          select: { userId: true },
        });
        const activeIds = new Set(memberships.map(({ userId }) => userId));
        if (memberUserIds.some((userId) => !activeIds.has(userId)))
          return { kind: "invalid-member" as const };
      }

      const team = await tx.team.create({
        data: {
          organizationId,
          name: payload.name!,
          description: payload.description ?? null,
          leadUserId: payload.leadUserId ?? null,
          members: {
            create: memberUserIds.map((userId) => ({ userId })),
          },
        },
        select: teamSelect,
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: "ORGANIZATION_TEAM_CREATED",
          targetType: "Team",
          targetId: team.id,
          requestId: res.locals.requestId,
          details: {
            name: team.name,
            leadUserId: payload.leadUserId ?? null,
            memberUserIds,
          },
        },
      });
      return { kind: "created" as const, team };
    });

    if (result.kind === "duplicate") {
      res.status(409).json({
        error: {
          code: "TEAM_NAME_ALREADY_EXISTS",
          message: "A team with this name already exists in the organization.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "invalid-member") {
      res.status(400).json({
        error: {
          code: "INVALID_TEAM_MEMBER",
          message:
            "Team members and the lead must be active organization members.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(201).json({ data: { team: shapeTeam(result.team) } });
  },
);

organizationTeamsRouter.patch(
  "/:organizationId/teams/:teamId",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const teamId = param(req, "teamId");
    const payload = parseTeamPayload(req.body, false);
    if (!payload || payload.expectedVersion === undefined) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide editable team fields and a positive expectedVersion.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const expectedVersion = payload.expectedVersion;

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.team.findFirst({
        where: { id: teamId, organizationId },
        select: {
          id: true,
          name: true,
          description: true,
          leadUserId: true,
          version: true,
        },
      });
      if (!current) return { kind: "not-found" as const };
      if (current.version !== expectedVersion)
        return {
          kind: "conflict" as const,
          currentVersion: current.version,
        };

      if (payload.name && payload.name !== current.name) {
        const duplicate = await tx.team.findFirst({
          where: {
            organizationId,
            id: { not: teamId },
            name: { equals: payload.name, mode: "insensitive" },
          },
          select: { id: true },
        });
        if (duplicate) return { kind: "duplicate" as const };
      }
      if (payload.leadUserId) {
        const leadMembership = await tx.membership.findFirst({
          where: {
            organizationId,
            userId: payload.leadUserId,
            status: MembershipStatus.ACTIVE,
          },
          select: { id: true },
        });
        if (!leadMembership) return { kind: "invalid-member" as const };
      }

      const changes: Record<
        string,
        { from: string | null; to: string | null }
      > = {};
      const updateData: {
        name?: string;
        description?: string | null;
        leadUserId?: string | null;
        version: { increment: number };
      } = { version: { increment: 1 } };
      if (payload.name !== undefined && payload.name !== current.name) {
        updateData.name = payload.name;
        changes.name = { from: current.name, to: payload.name };
      }
      if (
        payload.description !== undefined &&
        payload.description !== current.description
      ) {
        updateData.description = payload.description;
        changes.description = {
          from: current.description,
          to: payload.description,
        };
      }
      if (
        payload.leadUserId !== undefined &&
        payload.leadUserId !== current.leadUserId
      ) {
        updateData.leadUserId = payload.leadUserId;
        changes.leadUserId = {
          from: current.leadUserId,
          to: payload.leadUserId,
        };
      }
      if (Object.keys(changes).length === 0)
        return { kind: "unchanged" as const, version: current.version };

      const updated = await tx.team.updateMany({
        where: { id: teamId, organizationId, version: expectedVersion },
        data: updateData,
      });
      if (updated.count !== 1) {
        const latest = await tx.team.findFirst({
          where: { id: teamId, organizationId },
          select: { version: true },
        });
        return {
          kind: "conflict" as const,
          currentVersion: latest?.version,
        };
      }

      if (payload.leadUserId) {
        await tx.teamMembership.upsert({
          where: {
            teamId_userId: { teamId, userId: payload.leadUserId },
          },
          update: {},
          create: { organizationId, teamId, userId: payload.leadUserId },
        });
      }
      const team = await tx.team.findFirstOrThrow({
        where: { id: teamId, organizationId },
        select: teamSelect,
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: "ORGANIZATION_TEAM_UPDATED",
          targetType: "Team",
          targetId: teamId,
          requestId: res.locals.requestId,
          details: { changes, version: team.version },
        },
      });
      return { kind: "updated" as const, team };
    });

    if (result.kind === "not-found") return sendTeamNotFound(res);
    if (result.kind === "conflict") {
      res.status(409).json({
        error: {
          code: "VERSION_CONFLICT",
          message:
            "The team changed since it was loaded. Refresh and retry with the latest version.",
          currentVersion: result.currentVersion,
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "duplicate") {
      res.status(409).json({
        error: {
          code: "TEAM_NAME_ALREADY_EXISTS",
          message: "A team with this name already exists in the organization.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "invalid-member") {
      res.status(400).json({
        error: {
          code: "INVALID_TEAM_MEMBER",
          message: "The team lead must be an active organization member.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "unchanged") {
      res.status(200).json({
        data: { team: { id: teamId, version: result.version } },
      });
      return;
    }
    res.status(200).json({ data: { team: shapeTeam(result.team) } });
  },
);

organizationTeamsRouter.delete(
  "/:organizationId/teams/:teamId",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const teamId = param(req, "teamId");

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.team.findFirst({
        where: { id: teamId, organizationId },
        select: { id: true, name: true },
      });
      if (!current) return { kind: "not-found" as const };
      await tx.teamMembership.deleteMany({
        where: { organizationId, teamId },
      });
      await tx.team.delete({ where: { id: teamId, organizationId } });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: "ORGANIZATION_TEAM_DELETED",
          targetType: "Team",
          targetId: teamId,
          requestId: res.locals.requestId,
          details: { name: current.name },
        },
      });
      return { kind: "deleted" as const };
    });
    if (result.kind === "not-found") return sendTeamNotFound(res);
    res.status(200).json({ data: { deleted: true, id: teamId } });
  },
);

organizationTeamsRouter.post(
  "/:organizationId/teams/:teamId/members",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const teamId = param(req, "teamId");
    const bodyValue: unknown = req.body;
    if (
      typeof bodyValue !== "object" ||
      bodyValue === null ||
      Array.isArray(bodyValue) ||
      Object.keys(bodyValue as Record<string, unknown>).some(
        (field) => field !== "userId",
      )
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide a userId to add to the team.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const userId =
      typeof (bodyValue as Record<string, unknown>).userId === "string" &&
      ((bodyValue as Record<string, unknown>).userId as string).trim()
        ? ((bodyValue as Record<string, unknown>).userId as string).trim()
        : undefined;
    if (!userId) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide a userId to add to the team.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const team = await tx.team.findFirst({
        where: { id: teamId, organizationId },
        select: { id: true },
      });
      if (!team) return { kind: "team-not-found" as const };
      const membership = await tx.membership.findFirst({
        where: {
          organizationId,
          userId,
          status: MembershipStatus.ACTIVE,
        },
        select: { id: true },
      });
      if (!membership) return { kind: "invalid-member" as const };
      const existing = await tx.teamMembership.findUnique({
        where: { teamId_userId: { teamId, userId } },
        select: { id: true },
      });
      if (existing) return { kind: "exists" as const };
      await tx.teamMembership.create({
        data: { organizationId, teamId, userId },
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: "ORGANIZATION_TEAM_MEMBER_ADDED",
          targetType: "Team",
          targetId: teamId,
          requestId: res.locals.requestId,
          details: { userId },
        },
      });
      const updatedTeam = await tx.team.findFirstOrThrow({
        where: { id: teamId, organizationId },
        select: teamSelect,
      });
      return { kind: "created" as const, team: updatedTeam };
    });

    if (result.kind === "team-not-found") return sendTeamNotFound(res);
    if (result.kind === "invalid-member") {
      res.status(400).json({
        error: {
          code: "INVALID_TEAM_MEMBER",
          message: "The user must be an active organization member.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "exists") {
      res.status(409).json({
        error: {
          code: "TEAM_MEMBER_ALREADY_EXISTS",
          message: "This user is already a member of the team.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(201).json({ data: { team: shapeTeam(result.team) } });
  },
);

organizationTeamsRouter.delete(
  "/:organizationId/teams/:teamId/members/:userId",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const teamId = param(req, "teamId");
    const userId = param(req, "userId");

    const result = await prisma.$transaction(async (tx) => {
      const team = await tx.team.findFirst({
        where: { id: teamId, organizationId },
        select: { id: true, leadUserId: true, version: true },
      });
      if (!team) return { kind: "team-not-found" as const };
      const membership = await tx.teamMembership.findFirst({
        where: { organizationId, teamId, userId },
        select: { id: true },
      });
      if (!membership) return { kind: "member-not-found" as const };
      if (team.leadUserId === userId) {
        await tx.team.update({
          where: { id: teamId, organizationId },
          data: {
            leadUserId: null,
            version: { increment: 1 },
          },
        });
      }
      await tx.teamMembership.delete({
        where: { teamId_userId: { teamId, userId } },
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: "ORGANIZATION_TEAM_MEMBER_REMOVED",
          targetType: "Team",
          targetId: teamId,
          requestId: res.locals.requestId,
          details: { userId, wasLead: team.leadUserId === userId },
        },
      });
      return { kind: "deleted" as const };
    });

    if (result.kind === "team-not-found") return sendTeamNotFound(res);
    if (result.kind === "member-not-found") {
      res.status(404).json({
        error: {
          code: "TEAM_MEMBER_NOT_FOUND",
          message: "This user is not a member of the team.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(200).json({ data: { deleted: true, id: userId } });
  },
);
