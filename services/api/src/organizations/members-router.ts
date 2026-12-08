import {
  ActivityAction,
  InvitationStatus,
  MembershipStatus,
  OrganizationRole,
} from "@prisma/client";
import { createHash, randomBytes } from "node:crypto";
import { Router, type Request } from "express";
import { prisma } from "../db/prisma.js";
import {
  requireAuth,
  requireOrganization,
  requireOrganizationRole,
  type AuthContext,
} from "../auth/auth-middleware.js";
import { sendEmail } from "../notifications/email-provider.js";

export const organizationMembersRouter = Router();

function param(req: Request, name: string): string {
  const value = req.params[name];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    return null;
  return email;
}

function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function shapeOrganizationMember(membership: {
  id: string;
  userId: string;
  role: OrganizationRole;
  status: MembershipStatus;
  joinedAt: Date;
  updatedAt: Date;
  user: {
    id: string;
    name: string;
    email: string;
    platformRole: string;
  };
  _count: { projectLinks: number; teamLinks: number };
}) {
  return {
    userId: membership.userId,
    role: membership.role,
    status: membership.status,
    joinedAt: membership.joinedAt,
    updatedAt: membership.updatedAt,
    user: membership.user,
    counts: {
      projects: membership._count.projectLinks,
      teams: membership._count.teamLinks,
    },
  };
}

const organizationMemberSelect = {
  id: true,
  userId: true,
  role: true,
  status: true,
  joinedAt: true,
  updatedAt: true,
  user: {
    select: { id: true, name: true, email: true, platformRole: true },
  },
  _count: { select: { projectLinks: true, teamLinks: true } },
} as const;

function shapeInvitation(invitation: {
  id: string;
  email: string;
  role: OrganizationRole;
  status: InvitationStatus;
  expiresAt: Date;
  acceptedAt: Date | null;
  createdAt: Date;
  invitedBy: { id: string; name: string; email: string };
  acceptedBy: { id: string; name: string; email: string } | null;
}) {
  return {
    id: invitation.id,
    email: invitation.email,
    role: invitation.role,
    status: invitation.status,
    expiresAt: invitation.expiresAt,
    acceptedAt: invitation.acceptedAt,
    createdAt: invitation.createdAt,
    invitedBy: invitation.invitedBy,
    acceptedBy: invitation.acceptedBy,
  };
}

const invitationSelect = {
  id: true,
  email: true,
  role: true,
  status: true,
  expiresAt: true,
  acceptedAt: true,
  createdAt: true,
  invitedBy: {
    select: { id: true, name: true, email: true },
  },
  acceptedBy: {
    select: { id: true, name: true, email: true },
  },
} as const;

async function sendInvitationEmail(email: string, token: string) {
  const origin = process.env.WEB_ORIGIN ?? "http://localhost:3001";
  try {
    await sendEmail({
      to: email,
      subject: "You've been invited to WorkSphere",
      text: `Accept your invitation:\n${origin}/?invite=${token}\n\nThis link expires in 7 days.`,
    });
  } catch (cause) {
    console.error(
      JSON.stringify({
        level: "error",
        message: "invitation_email_failed",
        error: cause instanceof Error ? cause.message : "unknown error",
      }),
    );
  }
}

organizationMembersRouter.get(
  "/:organizationId/members",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
    OrganizationRole.AUDITOR,
  ),
  async (req, res) => {
    const organizationId = param(req, "organizationId");
    const memberships = await prisma.membership.findMany({
      where: { organizationId },
      orderBy: { user: { name: "asc" } },
      select: organizationMemberSelect,
    });
    res.status(200).json({
      data: {
        members: memberships.map(shapeOrganizationMember),
      },
    });
  },
);

organizationMembersRouter.patch(
  "/:organizationId/members/:userId",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const userId = param(req, "userId");

    const bodyValue: unknown = req.body;
    if (
      typeof bodyValue !== "object" ||
      bodyValue === null ||
      Array.isArray(bodyValue)
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "A membership update payload is required.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const body = bodyValue as Record<string, unknown>;
    if (
      Object.keys(body).some((field) => !["role", "status"].includes(field)) ||
      (!("role" in body) && !("status" in body))
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide a valid role and/or membership status to update.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const role =
      "role" in body
        ? Object.values(OrganizationRole).find(
            (candidate) => candidate === body.role,
          )
        : undefined;
    const status =
      "status" in body
        ? Object.values(MembershipStatus).find(
            (candidate) => candidate === body.status,
          )
        : undefined;
    if (("role" in body && !role) || ("status" in body && !status)) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide a valid role and/or membership status to update.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    if (userId === auth.userId) {
      res.status(400).json({
        error: {
          code: "SELF_MEMBERSHIP_CHANGE",
          message: "You cannot change your own organization membership.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.membership.findFirst({
        where: { organizationId, userId },
        select: { id: true, role: true, status: true },
      });
      if (!current) return { kind: "not-found" as const };

      if (
        role !== undefined &&
        auth.organizationRole !== OrganizationRole.OWNER
      )
        return { kind: "role-forbidden" as const };
      if (
        auth.organizationRole === OrganizationRole.PROJECT_MANAGER &&
        current.role !== OrganizationRole.TEAM_MEMBER
      )
        return { kind: "target-forbidden" as const };

      const losesActiveOwner =
        current.role === OrganizationRole.OWNER &&
        current.status === MembershipStatus.ACTIVE &&
        ((role !== undefined && role !== OrganizationRole.OWNER) ||
          (status !== undefined && status !== MembershipStatus.ACTIVE));
      if (losesActiveOwner) {
        const activeOwners = await tx.membership.count({
          where: {
            organizationId,
            role: OrganizationRole.OWNER,
            status: MembershipStatus.ACTIVE,
          },
        });
        if (activeOwners <= 1) return { kind: "last-owner" as const };
      }

      const membership = await tx.membership.update({
        where: { userId_organizationId: { userId, organizationId } },
        data: {
          ...(role !== undefined ? { role } : {}),
          ...(status !== undefined ? { status } : {}),
        },
        select: organizationMemberSelect,
      });
      if (
        status === MembershipStatus.SUSPENDED ||
        status === MembershipStatus.REMOVED
      ) {
        await tx.authSession.updateMany({
          where: { userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: "ORGANIZATION_MEMBER_UPDATED",
          targetType: "Membership",
          targetId: membership.id,
          requestId: res.locals.requestId,
          details: {
            userId,
            previousRole: current.role,
            role: membership.role,
            previousStatus: current.status,
            status: membership.status,
          },
        },
      });
      return { kind: "updated" as const, membership };
    });

    if (result.kind === "not-found") {
      res.status(404).json({
        error: {
          code: "ORGANIZATION_MEMBER_NOT_FOUND",
          message: "This user is not a member of the organization.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (
      result.kind === "role-forbidden" ||
      result.kind === "target-forbidden"
    ) {
      res.status(403).json({
        error: {
          code: "FORBIDDEN",
          message: "Your organization role cannot update this member.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "last-owner") {
      res.status(409).json({
        error: {
          code: "LAST_OWNER_PROTECTED",
          message:
            "The last active organization owner cannot be removed or demoted.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(200).json({
      data: { member: shapeOrganizationMember(result.membership) },
    });
  },
);

organizationMembersRouter.get(
  "/:organizationId/invitations",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const organizationId = param(req, "organizationId");
    await prisma.$transaction(async (tx) => {
      await tx.invitation.updateMany({
        where: {
          organizationId,
          status: InvitationStatus.PENDING,
          expiresAt: { lte: new Date() },
        },
        data: { status: InvitationStatus.EXPIRED },
      });
    });
    const invitations = await prisma.invitation.findMany({
      where: { organizationId },
      orderBy: { createdAt: "desc" },
      select: invitationSelect,
    });
    res.status(200).json({
      data: {
        invitations: invitations.map(shapeInvitation),
      },
    });
  },
);

organizationMembersRouter.post(
  "/:organizationId/invitations",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const bodyValue: unknown = req.body;
    if (
      typeof bodyValue !== "object" ||
      bodyValue === null ||
      Array.isArray(bodyValue)
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "An invitation payload is required.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const body = bodyValue as Record<string, unknown>;
    if (Object.keys(body).some((field) => !["email", "role"].includes(field))) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide a valid email and organization role.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const email = normalizeEmail(body.email);
    const role = Object.values(OrganizationRole).find(
      (candidate) => candidate === body.role,
    );
    if (!email || !role) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide a valid email and organization role.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (
      role === OrganizationRole.OWNER &&
      auth.organizationRole !== OrganizationRole.OWNER
    ) {
      res.status(403).json({
        error: {
          code: "FORBIDDEN",
          message: "Only organization owners can invite owners.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const token = randomBytes(32).toString("base64url");
    const result = await prisma.$transaction(async (tx) => {
      const user = await tx.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
        select: { id: true },
      });
      if (user) {
        const existingMembership = await tx.membership.findFirst({
          where: {
            organizationId,
            userId: user.id,
            status: MembershipStatus.ACTIVE,
          },
          select: { id: true },
        });
        if (existingMembership) return { kind: "already-member" as const };
      }

      await tx.invitation.updateMany({
        where: {
          organizationId,
          email,
          status: InvitationStatus.PENDING,
          expiresAt: { lte: new Date() },
        },
        data: { status: InvitationStatus.EXPIRED },
      });
      const pending = await tx.invitation.findFirst({
        where: {
          organizationId,
          email,
          status: InvitationStatus.PENDING,
        },
        select: { id: true },
      });
      if (pending) return { kind: "already-pending" as const };

      const invitation = await tx.invitation.create({
        data: {
          organizationId,
          email,
          role,
          tokenHash: hashInvitationToken(token),
          invitedById: auth.userId,
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        },
        select: invitationSelect,
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: ActivityAction.MEMBER_INVITED,
          details: { invitationId: invitation.id, email, role },
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: "ORGANIZATION_MEMBER_INVITED",
          targetType: "Invitation",
          targetId: invitation.id,
          requestId: res.locals.requestId,
          details: { email, role },
        },
      });
      return { kind: "created" as const, invitation };
    });

    if (result.kind === "already-member") {
      res.status(409).json({
        error: {
          code: "ORGANIZATION_MEMBER_ALREADY_EXISTS",
          message:
            "This email already belongs to an active organization member.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "already-pending") {
      res.status(409).json({
        error: {
          code: "INVITATION_ALREADY_PENDING",
          message:
            "A pending invitation already exists for this email. Resend it instead.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    await sendInvitationEmail(result.invitation.email, token);
    res.status(201).json({
      data: {
        invitation: shapeInvitation(result.invitation),
        token,
        acceptancePath: `/?invite=${token}`,
      },
    });
  },
);

organizationMembersRouter.post(
  "/:organizationId/invitations/:invitationId/resend",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const invitationId = param(req, "invitationId");
    const token = randomBytes(32).toString("base64url");

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.invitation.findFirst({
        where: { id: invitationId, organizationId },
        select: {
          id: true,
          role: true,
          status: true,
          expiresAt: true,
        },
      });
      if (!current) return { kind: "not-found" as const };
      if (
        current.role === OrganizationRole.OWNER &&
        auth.organizationRole !== OrganizationRole.OWNER
      )
        return { kind: "forbidden" as const };
      if (
        current.status === InvitationStatus.ACCEPTED ||
        current.status === InvitationStatus.REVOKED
      )
        return { kind: "not-pending" as const };

      const invitation = await tx.invitation.update({
        where: { id: invitationId, organizationId },
        data: {
          tokenHash: hashInvitationToken(token),
          status: InvitationStatus.PENDING,
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          acceptedById: null,
          acceptedAt: null,
        },
        select: invitationSelect,
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: ActivityAction.MEMBER_INVITED,
          details: { invitationId, resent: true },
        },
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: "ORGANIZATION_MEMBER_INVITATION_RESENT",
          targetType: "Invitation",
          targetId: invitationId,
          requestId: res.locals.requestId,
          details: { email: invitation.email, role: invitation.role },
        },
      });
      return { kind: "updated" as const, invitation };
    });

    if (result.kind === "not-found") {
      res.status(404).json({
        error: {
          code: "INVITATION_NOT_FOUND",
          message: "The requested invitation was not found.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "forbidden") {
      res.status(403).json({
        error: {
          code: "FORBIDDEN",
          message: "Only organization owners can resend owner invitations.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "not-pending") {
      res.status(409).json({
        error: {
          code: "INVITATION_NOT_PENDING",
          message: "Only pending or expired invitations can be resent.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    await sendInvitationEmail(result.invitation.email, token);
    res.status(200).json({
      data: {
        invitation: shapeInvitation(result.invitation),
        token,
        acceptancePath: `/?invite=${token}`,
      },
    });
  },
);

organizationMembersRouter.delete(
  "/:organizationId/invitations/:invitationId",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const invitationId = param(req, "invitationId");

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.invitation.findFirst({
        where: { id: invitationId, organizationId },
        select: {
          id: true,
          role: true,
          status: true,
          expiresAt: true,
          email: true,
        },
      });
      if (!current) return { kind: "not-found" as const };
      if (
        current.role === OrganizationRole.OWNER &&
        auth.organizationRole !== OrganizationRole.OWNER
      )
        return { kind: "forbidden" as const };
      if (current.status === InvitationStatus.ACCEPTED)
        return { kind: "accepted" as const };
      if (current.status === InvitationStatus.REVOKED)
        return { kind: "already-revoked" as const };

      const nextStatus =
        current.status === InvitationStatus.PENDING &&
        current.expiresAt <= new Date()
          ? InvitationStatus.EXPIRED
          : InvitationStatus.REVOKED;
      const invitation = await tx.invitation.update({
        where: { id: invitationId, organizationId },
        data: { status: nextStatus },
        select: invitationSelect,
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: auth.userId,
          action: "ORGANIZATION_MEMBER_INVITATION_REVOKED",
          targetType: "Invitation",
          targetId: invitationId,
          requestId: res.locals.requestId,
          details: { email: current.email, status: nextStatus },
        },
      });
      return { kind: "updated" as const, invitation };
    });

    if (result.kind === "not-found") {
      res.status(404).json({
        error: {
          code: "INVITATION_NOT_FOUND",
          message: "The requested invitation was not found.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "forbidden") {
      res.status(403).json({
        error: {
          code: "FORBIDDEN",
          message: "Only organization owners can revoke owner invitations.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "accepted") {
      res.status(409).json({
        error: {
          code: "INVITATION_NOT_PENDING",
          message: "Accepted invitations cannot be revoked.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "already-revoked") {
      res.status(200).json({ data: { deleted: true, id: invitationId } });
      return;
    }
    res.status(200).json({
      data: {
        invitation: shapeInvitation(result.invitation),
        deleted: true,
        id: invitationId,
      },
    });
  },
);
