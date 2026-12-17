import {
  ActivityAction,
  InvitationStatus,
  MembershipStatus,
  OrganizationRole,
  Prisma,
  type User,
} from "@prisma/client";
import { createHash } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { prisma } from "../db/prisma.js";
import { hashPassword, verifyPassword } from "../security/password.js";
import {
  createRefreshToken,
  hashRefreshToken,
  issueAccessToken,
  refreshSessionLifetimeMs,
  refreshTokenMatches,
} from "../security/tokens.js";
import {
  requireAuth,
  requireOrganization,
  requireOrganizationRole,
  type AuthContext,
} from "./auth-middleware.js";
import { taskRouter } from "../tasks/task-router.js";
import { dashboardRouter } from "../organizations/dashboard-router.js";
import { organizationMembersRouter } from "../organizations/members-router.js";
import { organizationTeamsRouter } from "../organizations/teams-router.js";
import { analyticsRouter } from "../organizations/analytics-router.js";
import { notificationsRouter } from "../organizations/notifications-router.js";
import { workflowsRouter } from "../organizations/workflows-router.js";
import { realtimeRouter } from "../organizations/realtime-router.js";
import { webhooksRouter } from "../organizations/webhooks-router.js";
import { exportsRouter } from "../organizations/exports-router.js";
import { organizationSettingsRouter } from "../organizations/settings-router.js";
import { startWebhookDispatcher } from "../webhooks/webhook-service.js";

startWebhookDispatcher();

export const authRouter = Router();
const REFRESH_COOKIE = "worksphere_refresh";
const COOKIE_PATH = "/api/v1/auth";
let dummyPasswordHash: Promise<string> | undefined;

function getDummyPasswordHash(): Promise<string> {
  dummyPasswordHash ??= hashPassword("worksphere-invalid-user-timing-password");
  return dummyPasswordHash;
}

function cookieOptions(maxAgeSeconds?: number): string {
  const values = [
    `${REFRESH_COOKIE}=`,
    `Path=${COOKIE_PATH}`,
    "HttpOnly",
    "SameSite=Strict",
  ];
  if (process.env.NODE_ENV === "production") values.push("Secure");
  if (maxAgeSeconds !== undefined) values.push(`Max-Age=${maxAgeSeconds}`);
  return values.join("; ");
}

function setRefreshCookie(res: Response, refreshToken: string) {
  const maxAge = Math.floor(refreshSessionLifetimeMs / 1000);
  res.setHeader(
    "Set-Cookie",
    `${REFRESH_COOKIE}=${encodeURIComponent(refreshToken)}; Path=${COOKIE_PATH}; HttpOnly; SameSite=Strict${process.env.NODE_ENV === "production" ? "; Secure" : ""}; Max-Age=${maxAge}`,
  );
}

function clearRefreshCookie(res: Response) {
  res.setHeader(
    "Set-Cookie",
    `${cookieOptions(0)}; Expires=Thu, 01 Jan 1970 00:00:00 GMT`,
  );
}

function readRefreshCookie(req: Request): string | null {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== REFRESH_COOKIE)
      continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

function validOrigin(req: Request, res: Response): boolean {
  const origin = req.header("origin");
  const expected = process.env.WEB_ORIGIN ?? "http://localhost:3001";
  if (!origin || origin === expected) return true;
  res.status(403).json({
    error: {
      code: "INVALID_ORIGIN",
      message: "The request origin is not allowed.",
      requestId: res.locals.requestId,
    },
  });
  return false;
}

function safeUser(user: Pick<User, "id" | "email" | "name" | "platformRole">) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    platformRole: user.platformRole,
  };
}

function requestOrganizationId(req: Request): string {
  const value = req.params.organizationId;
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: {
    error: {
      code: "RATE_LIMITED",
      message: "Too many login attempts. Try again later.",
    },
  },
});

authRouter.post("/login", loginLimiter, async (req, res) => {
  if (!validOrigin(req, res)) return;

  const body: unknown = req.body;
  if (
    typeof body !== "object" ||
    body === null ||
    !("email" in body) ||
    !("password" in body)
  ) {
    res.status(400).json({
      error: {
        code: "INVALID_REQUEST",
        message: "Email and password are required.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }
  const email =
    typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (
    !email ||
    email.length > 254 ||
    !email.includes("@") ||
    !password ||
    password.length > 1024
  ) {
    res.status(400).json({
      error: {
        code: "INVALID_REQUEST",
        message: "Enter a valid email and password.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }

  const user = await prisma.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
  });
  const passwordValid = await verifyPassword(
    password,
    user?.passwordHash ?? (await getDummyPasswordHash()),
  );
  if (!user || !passwordValid) {
    res.status(401).json({
      error: {
        code: "INVALID_CREDENTIALS",
        message: "Email or password is incorrect.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }

  const { sessionId, token } = createRefreshToken();
  const accessToken = issueAccessToken(user.id, sessionId);
  const now = new Date();
  await prisma.authSession.create({
    data: {
      id: sessionId,
      userId: user.id,
      refreshTokenHash: hashRefreshToken(token),
      expiresAt: new Date(now.getTime() + refreshSessionLifetimeMs),
      userAgent: req.get("user-agent")?.slice(0, 500),
      ipAddress: req.ip?.slice(0, 64),
    },
  });
  setRefreshCookie(res, token);
  res.status(200).json({
    data: { accessToken, tokenType: "Bearer", user: safeUser(user) },
  });
});

authRouter.post("/refresh", async (req, res) => {
  if (!validOrigin(req, res)) return;
  const oldToken = readRefreshCookie(req);
  if (!oldToken) {
    clearRefreshCookie(res);
    res.status(401).json({
      error: {
        code: "INVALID_SESSION",
        message: "A valid refresh session is required.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }
  const [sessionId] = oldToken.split(".");
  if (!sessionId) {
    clearRefreshCookie(res);
    res.status(401).json({
      error: {
        code: "INVALID_SESSION",
        message: "A valid refresh session is required.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }

  const now = new Date();
  const rotated = await prisma.$transaction(async (tx) => {
    const session = await tx.authSession.findUnique({
      where: { id: sessionId },
      include: { user: true },
    });
    if (
      !session ||
      session.revokedAt ||
      session.expiresAt <= now ||
      !refreshTokenMatches(oldToken, session.refreshTokenHash)
    )
      return null;

    const { token } = createRefreshToken(session.id);
    const accessToken = issueAccessToken(session.userId, session.id);
    const newHash = hashRefreshToken(token);
    const updated = await tx.authSession.updateMany({
      where: {
        id: session.id,
        refreshTokenHash: session.refreshTokenHash,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      data: {
        refreshTokenHash: newHash,
        expiresAt: new Date(now.getTime() + refreshSessionLifetimeMs),
        lastUsedAt: now,
      },
    });
    if (updated.count !== 1) return null;
    return { session, token, accessToken };
  });

  if (!rotated) {
    clearRefreshCookie(res);
    res.status(401).json({
      error: {
        code: "INVALID_SESSION",
        message: "A valid refresh session is required.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }

  setRefreshCookie(res, rotated.token);
  res.status(200).json({
    data: {
      accessToken: rotated.accessToken,
      tokenType: "Bearer",
      user: safeUser(rotated.session.user),
    },
  });
});

authRouter.post("/logout", async (req, res) => {
  if (!validOrigin(req, res)) return;
  const token = readRefreshCookie(req);
  if (token) {
    const [sessionId] = token.split(".");
    if (sessionId) {
      const session = await prisma.authSession.findUnique({
        where: { id: sessionId },
      });
      if (
        session &&
        refreshTokenMatches(token, session.refreshTokenHash) &&
        !session.revokedAt
      ) {
        await prisma.authSession.updateMany({
          where: {
            id: sessionId,
            refreshTokenHash: session.refreshTokenHash,
            revokedAt: null,
          },
          data: { revokedAt: new Date() },
        });
      }
    }
  }
  clearRefreshCookie(res);
  res.status(204).end();
});

authRouter.get("/me", requireAuth, (req, res) => {
  const auth = res.locals.auth as AuthContext;
  res.status(200).json({
    data: {
      user: {
        id: auth.userId,
        email: auth.email,
        name: auth.name,
        platformRole: auth.platformRole,
      },
    },
  });
});

authRouter.patch("/me", requireAuth, async (req, res) => {
  const auth = res.locals.auth as AuthContext;
  const rawName = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (rawName.length < 2 || rawName.length > 120) {
    res.status(400).json({
      error: {
        code: "VALIDATION_ERROR",
        message: "Name must be between 2 and 120 characters.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }

  const updatedUser = await prisma.user.update({
    where: { id: auth.userId },
    data: { name: rawName },
    select: {
      id: true,
      email: true,
      name: true,
      platformRole: true,
    },
  });

  res.status(200).json({
    data: {
      user: updatedUser,
    },
  });
});

authRouter.get("/organizations", requireAuth, async (_req, res) => {
  const auth = res.locals.auth as AuthContext;
  const memberships = await prisma.membership.findMany({
    where: {
      userId: auth.userId,
      status: "ACTIVE",
      organization: { status: "ACTIVE" },
    },
    select: {
      role: true,
      organization: { select: { id: true, name: true, slug: true } },
    },
    orderBy: { joinedAt: "asc" },
  });
  res.status(200).json({
    data: {
      organizations: memberships.map(({ role, organization }) => ({
        ...organization,
        role,
      })),
    },
  });
});

function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function invitationTokenFrom(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const token = value.trim();
  return token.length >= 20 && token.length <= 200 ? token : null;
}

async function loadInvitationForToken(
  tx: Prisma.TransactionClient,
  tokenHash: string,
) {
  const invitation = await tx.invitation.findFirst({
    where: { tokenHash },
    include: {
      organization: { select: { id: true, name: true, status: true } },
    },
  });
  if (!invitation) return { kind: "not-found" as const };
  if (
    invitation.status === InvitationStatus.PENDING &&
    invitation.expiresAt <= new Date()
  ) {
    const expired = await tx.invitation.update({
      where: { id: invitation.id },
      data: { status: InvitationStatus.EXPIRED },
      include: {
        organization: { select: { id: true, name: true, status: true } },
      },
    });
    return { kind: "expired" as const, invitation: expired };
  }
  if (invitation.status !== InvitationStatus.PENDING)
    return { kind: "not-pending" as const, invitation };
  return { kind: "pending" as const, invitation };
}

authRouter.get("/invitations/validate", async (req, res) => {
  const token = invitationTokenFrom(req.query.token);
  if (!token) {
    res.status(400).json({
      error: {
        code: "INVALID_REQUEST",
        message: "A valid invitation token is required.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }
  const result = await prisma.$transaction(async (tx) =>
    loadInvitationForToken(tx, hashInvitationToken(token)),
  );
  if (result.kind === "not-found") {
    res.status(404).json({
      error: {
        code: "INVITATION_NOT_FOUND",
        message: "This invitation was not found.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }
  res.status(200).json({
    data: {
      invitation: {
        organization: {
          id: result.invitation.organization.id,
          name: result.invitation.organization.name,
        },
        email: result.invitation.email,
        role: result.invitation.role,
        status: result.invitation.status,
        expiresAt: result.invitation.expiresAt,
      },
      valid: result.kind === "pending",
    },
  });
});

authRouter.post(
  "/invitations/accept-authenticated",
  requireAuth,
  async (req, res) => {
    if (!validOrigin(req, res)) return;
    const auth = res.locals.auth as AuthContext;
    const bodyValue: unknown = req.body;
    if (
      typeof bodyValue !== "object" ||
      bodyValue === null ||
      Array.isArray(bodyValue) ||
      Object.keys(bodyValue as Record<string, unknown>).some(
        (field) => field !== "token",
      )
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "An invitation token is required.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const token = invitationTokenFrom(
      (bodyValue as Record<string, unknown>).token,
    );
    if (!token) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "A valid invitation token is required.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const lookup = await loadInvitationForToken(
        tx,
        hashInvitationToken(token),
      );
      if (lookup.kind !== "pending") return lookup;
      const { invitation } = lookup;
      if (invitation.organization.status !== "ACTIVE")
        return { kind: "organization-inactive" as const, invitation };
      if (auth.email.trim().toLowerCase() !== invitation.email)
        return { kind: "email-mismatch" as const, invitation };

      const existing = await tx.membership.findFirst({
        where: {
          organizationId: invitation.organizationId,
          userId: auth.userId,
          status: MembershipStatus.ACTIVE,
        },
        select: { id: true },
      });
      if (existing) return { kind: "already-member" as const, invitation };

      await tx.membership.upsert({
        where: {
          userId_organizationId: {
            userId: auth.userId,
            organizationId: invitation.organizationId,
          },
        },
        update: { role: invitation.role, status: MembershipStatus.ACTIVE },
        create: {
          organizationId: invitation.organizationId,
          userId: auth.userId,
          role: invitation.role,
          status: MembershipStatus.ACTIVE,
        },
      });
      await tx.invitation.update({
        where: { id: invitation.id },
        data: {
          status: InvitationStatus.ACCEPTED,
          acceptedById: auth.userId,
          acceptedAt: new Date(),
        },
      });
      await tx.activityEvent.create({
        data: {
          organizationId: invitation.organizationId,
          actorId: auth.userId,
          action: ActivityAction.MEMBER_JOINED,
          details: { invitationId: invitation.id, role: invitation.role },
        },
      });
      return { kind: "accepted" as const, invitation };
    });

    if (result.kind === "not-found") {
      res.status(404).json({
        error: {
          code: "INVITATION_NOT_FOUND",
          message: "This invitation was not found.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "expired") {
      res.status(400).json({
        error: {
          code: "INVITATION_EXPIRED",
          message: "This invitation has expired. Ask for a new invitation.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "not-pending") {
      res.status(409).json({
        error: {
          code: "INVITATION_NOT_PENDING",
          message: "This invitation is no longer pending.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "organization-inactive") {
      res.status(400).json({
        error: {
          code: "INVITATION_ORGANIZATION_INACTIVE",
          message: "This organization is not active.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "email-mismatch") {
      res.status(403).json({
        error: {
          code: "INVITATION_EMAIL_MISMATCH",
          message:
            "Sign in with the invited email address to accept this invitation.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "already-member") {
      res.status(409).json({
        error: {
          code: "ORGANIZATION_MEMBER_ALREADY_EXISTS",
          message: "You are already an active member of this organization.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(200).json({
      data: {
        organizationId: result.invitation.organizationId,
        role: result.invitation.role,
      },
    });
  },
);

authRouter.post("/invitations/accept", loginLimiter, async (req, res) => {
  if (!validOrigin(req, res)) return;
  const bodyValue: unknown = req.body;
  if (
    typeof bodyValue !== "object" ||
    bodyValue === null ||
    Array.isArray(bodyValue) ||
    Object.keys(bodyValue as Record<string, unknown>).some(
      (field) => !["token", "name", "password"].includes(field),
    )
  ) {
    res.status(400).json({
      error: {
        code: "INVALID_REQUEST",
        message: "Invitation token, name, and password are required.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }
  const body = bodyValue as Record<string, unknown>;
  const token = invitationTokenFrom(body.token);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (
    !token ||
    !name ||
    name.length > 120 ||
    password.length < 12 ||
    password.length > 1024
  ) {
    res.status(400).json({
      error: {
        code: "INVALID_REQUEST",
        message:
          "Provide a valid invitation token, name, and a password of at least 12 characters.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }

  const passwordHash = await hashPassword(password);
  const result = await prisma.$transaction(async (tx) => {
    const lookup = await loadInvitationForToken(tx, hashInvitationToken(token));
    if (lookup.kind !== "pending") return lookup;
    const { invitation } = lookup;
    if (invitation.organization.status !== "ACTIVE")
      return { kind: "organization-inactive" as const, invitation };

    const existingUser = await tx.user.findFirst({
      where: { email: { equals: invitation.email, mode: "insensitive" } },
      select: { id: true },
    });
    if (existingUser) return { kind: "email-registered" as const, invitation };

    const user = await tx.user.create({
      data: { email: invitation.email, name, passwordHash },
    });
    await tx.membership.create({
      data: {
        organizationId: invitation.organizationId,
        userId: user.id,
        role: invitation.role,
        status: MembershipStatus.ACTIVE,
      },
    });
    await tx.invitation.update({
      where: { id: invitation.id },
      data: {
        status: InvitationStatus.ACCEPTED,
        acceptedById: user.id,
        acceptedAt: new Date(),
      },
    });
    await tx.activityEvent.create({
      data: {
        organizationId: invitation.organizationId,
        actorId: user.id,
        action: ActivityAction.MEMBER_JOINED,
        details: { invitationId: invitation.id, role: invitation.role },
      },
    });
    return { kind: "accepted" as const, user };
  });

  if (result.kind === "not-found") {
    res.status(404).json({
      error: {
        code: "INVITATION_NOT_FOUND",
        message: "This invitation was not found.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }
  if (result.kind === "expired") {
    res.status(400).json({
      error: {
        code: "INVITATION_EXPIRED",
        message: "This invitation has expired. Ask for a new invitation.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }
  if (result.kind === "not-pending") {
    res.status(409).json({
      error: {
        code: "INVITATION_NOT_PENDING",
        message: "This invitation is no longer pending.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }
  if (result.kind === "organization-inactive") {
    res.status(400).json({
      error: {
        code: "INVITATION_ORGANIZATION_INACTIVE",
        message: "This organization is not active.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }
  if (result.kind === "email-registered") {
    res.status(409).json({
      error: {
        code: "INVITATION_EMAIL_REGISTERED",
        message:
          "An account with this email already exists. Sign in and accept the invitation instead.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }

  const { sessionId, token: refreshToken } = createRefreshToken();
  const accessToken = issueAccessToken(result.user.id, sessionId);
  const now = new Date();
  await prisma.authSession.create({
    data: {
      id: sessionId,
      userId: result.user.id,
      refreshTokenHash: hashRefreshToken(refreshToken),
      expiresAt: new Date(now.getTime() + refreshSessionLifetimeMs),
      userAgent: req.get("user-agent")?.slice(0, 500),
      ipAddress: req.ip?.slice(0, 64),
    },
  });
  setRefreshCookie(res, refreshToken);
  res.status(201).json({
    data: {
      accessToken,
      tokenType: "Bearer",
      user: safeUser(result.user),
    },
  });
});

export const organizationRouter = Router();
organizationRouter.use(organizationMembersRouter);
organizationRouter.use(organizationTeamsRouter);
organizationRouter.use(analyticsRouter);
organizationRouter.use(notificationsRouter);
organizationRouter.use(workflowsRouter);
organizationRouter.use(realtimeRouter);
organizationRouter.use(webhooksRouter);
organizationRouter.use(exportsRouter);
organizationRouter.use(organizationSettingsRouter);
organizationRouter.use(taskRouter);
organizationRouter.use(dashboardRouter);
organizationRouter.get(
  "/:organizationId/projects",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = requestOrganizationId(req);
    const canViewAllProjects =
      auth.organizationRole === OrganizationRole.OWNER ||
      auth.organizationRole === OrganizationRole.PROJECT_MANAGER ||
      auth.organizationRole === OrganizationRole.AUDITOR;
    const where: Prisma.ProjectWhereInput = {
      organizationId,
      ...(canViewAllProjects
        ? {}
        : { memberships: { some: { userId: auth.userId } } }),
    };
    const projects = await prisma.project.findMany({
      where,
      select: {
        id: true,
        name: true,
        description: true,
        status: true,
        startDate: true,
        dueDate: true,
        version: true,
        createdAt: true,
        updatedAt: true,
        createdBy: { select: { name: true } },
        _count: { select: { tasks: true } },
      },
      orderBy: { updatedAt: "desc" },
    });
    const projectIds = projects.map((project) => project.id);
    const managedProjectIds = new Set(
      (
        await prisma.projectMembership.findMany({
          where: {
            organizationId,
            userId: auth.userId,
            projectId: { in: projectIds },
            accessRole: "MANAGER",
          },
          select: { projectId: true },
        })
      ).map(({ projectId }) => projectId),
    );
    const canManageAllProjects =
      auth.organizationRole === OrganizationRole.OWNER ||
      auth.organizationRole === OrganizationRole.PROJECT_MANAGER;
    const taskGroups = projectIds.length
      ? await prisma.task.groupBy({
          by: ["projectId", "status"],
          where: { organizationId, projectId: { in: projectIds } },
          _count: { _all: true },
        })
      : [];
    const completedByProject = new Map<string, number>();
    for (const group of taskGroups) {
      if (group.status === "DONE") {
        completedByProject.set(group.projectId, group._count._all);
      }
    }
    res.status(200).json({
      data: {
        projects: projects.map((project) => {
          const totalTasks = project._count.tasks;
          const completedTasks = completedByProject.get(project.id) ?? 0;
          return {
            id: project.id,
            name: project.name,
            description: project.description,
            status: project.status,
            startDate: project.startDate,
            dueDate: project.dueDate,
            version: project.version,
            createdAt: project.createdAt,
            updatedAt: project.updatedAt,
            ownerName: project.createdBy.name,
            totalTasks,
            completedTasks,
            progress: totalTasks
              ? Math.round((completedTasks / totalTasks) * 100)
              : 0,
            canManage:
              canManageAllProjects || managedProjectIds.has(project.id),
          };
        }),
      },
    });
  },
);

organizationRouter.post(
  "/:organizationId/projects",
  requireAuth,
  requireOrganization,
  requireOrganizationRole(
    OrganizationRole.OWNER,
    OrganizationRole.PROJECT_MANAGER,
  ),
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = requestOrganizationId(req);
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    const description =
      typeof req.body?.description === "string"
        ? req.body.description.trim()
        : undefined;
    const startDateValue = req.body?.startDate;
    const dueDateValue = req.body?.dueDate;
    const startDate =
      typeof startDateValue === "string" && startDateValue
        ? new Date(`${startDateValue}T00:00:00.000Z`)
        : null;
    const dueDate =
      typeof dueDateValue === "string" && dueDateValue
        ? new Date(`${dueDateValue}T00:00:00.000Z`)
        : null;
    const validDate = (value: unknown, parsed: Date | null) =>
      value === undefined ||
      value === null ||
      value === "" ||
      (typeof value === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        parsed !== null &&
        !Number.isNaN(parsed.getTime()) &&
        parsed.toISOString().slice(0, 10) === value);
    if (
      !name ||
      name.length > 120 ||
      (description !== undefined && description.length > 2000) ||
      !validDate(startDateValue, startDate) ||
      !validDate(dueDateValue, dueDate) ||
      (startDate && dueDate && startDate > dueDate)
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide a project name up to 120 characters, description up to 2000 characters, valid dates, and a due date no earlier than the start date.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const project = await prisma.$transaction(async (tx) => {
      const created = await tx.project.create({
        data: {
          organizationId,
          name,
          description,
          startDate,
          dueDate,
          createdById: auth.userId,
          memberships: {
            create: { userId: auth.userId, accessRole: "MANAGER" },
          },
        },
        select: {
          id: true,
          name: true,
          description: true,
          status: true,
          startDate: true,
          dueDate: true,
          version: true,
          createdAt: true,
        },
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          projectId: created.id,
          action: "PROJECT_CREATED",
          details: { projectName: created.name },
        },
      });
      return created;
    });
    res.status(201).json({ data: { project } });
  },
);
