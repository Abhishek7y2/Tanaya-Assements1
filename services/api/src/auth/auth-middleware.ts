import type { RequestHandler } from "express";
import {
  MembershipStatus,
  OrganizationStatus,
  PlatformRole,
  type OrganizationRole,
} from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { verifyAccessToken } from "../security/tokens.js";

export interface AuthContext {
  userId: string;
  sessionId: string;
  email: string;
  name: string;
  platformRole: string;
  organizationId?: string;
  organizationRole?: OrganizationRole;
}

export const requireAuth: RequestHandler = async (req, res, next) => {
  const authorization = req.header("authorization");
  const token = authorization?.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";
  const claims = verifyAccessToken(token);
  if (!claims) {
    res.status(401).json({
      error: {
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }

  const session = await prisma.authSession.findFirst({
    where: {
      id: claims.sid,
      userId: claims.sub,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    select: {
      id: true,
      user: {
        select: { id: true, email: true, name: true, platformRole: true },
      },
    },
  });
  if (!session) {
    res.status(401).json({
      error: {
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }

  res.locals.auth = {
    userId: session.user.id,
    sessionId: session.id,
    email: session.user.email,
    name: session.user.name,
    platformRole: session.user.platformRole,
  } satisfies AuthContext;
  next();
};

export const requireOrganization: RequestHandler = async (req, res, next) => {
  const auth = res.locals.auth as AuthContext | undefined;
  if (!auth) {
    res.status(401).json({
      error: {
        code: "UNAUTHENTICATED",
        message: "Authentication is required.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }

  const pathOrganizationId = Array.isArray(req.params.organizationId)
    ? req.params.organizationId[0]
    : req.params.organizationId;
  const headerOrganizationId = req.header("x-organization-id");
  if (
    pathOrganizationId &&
    headerOrganizationId &&
    pathOrganizationId !== headerOrganizationId
  ) {
    res.status(403).json({
      error: {
        code: "FORBIDDEN",
        message: "You do not have access to this organization.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }
  const organizationId = pathOrganizationId ?? headerOrganizationId;
  if (!organizationId) {
    res.status(400).json({
      error: {
        code: "ORGANIZATION_REQUIRED",
        message: "An organization scope is required.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }

  const membership = await prisma.membership.findFirst({
    where: {
      userId: auth.userId,
      organizationId,
      status: MembershipStatus.ACTIVE,
      organization: { status: OrganizationStatus.ACTIVE },
    },
    select: { role: true },
  });
  if (!membership) {
    res.status(404).json({
      error: {
        code: "ORGANIZATION_NOT_FOUND",
        message: "The requested organization was not found.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }

  res.locals.auth = {
    ...auth,
    organizationId,
    organizationRole: membership.role,
  } satisfies AuthContext;
  next();
};

export function requireOrganizationRole(
  ...roles: OrganizationRole[]
): RequestHandler {
  return (_req, res, next) => {
    const auth = res.locals.auth as AuthContext | undefined;
    if (!auth?.organizationRole || !roles.includes(auth.organizationRole)) {
      res.status(403).json({
        error: {
          code: "FORBIDDEN",
          message: "Your organization role cannot perform this action.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    next();
  };
}

/**
 * Platform-wide authorization. This is deliberately independent of any
 * organization role: an organization OWNER is not a platform administrator.
 */
export const requirePlatformAdmin: RequestHandler = (_req, res, next) => {
  const auth = res.locals.auth as AuthContext | undefined;
  if (!auth || auth.platformRole !== PlatformRole.PLATFORM_ADMIN) {
    res.status(403).json({
      error: {
        code: "PLATFORM_ADMIN_REQUIRED",
        message: "This action requires a platform administrator.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }
  next();
};
