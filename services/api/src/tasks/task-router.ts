import {
  ActivityAction,
  MembershipStatus,
  MilestoneStatus,
  NotificationType,
  OrganizationRole,
  ProjectAccessRole,
  ProjectStatus,
  TaskPriority,
  TaskStatus,
  WorkflowEvent,
} from "@prisma/client";
import { randomUUID } from "node:crypto";
import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import multer from "multer";
import { prisma } from "../db/prisma.js";
import { getAttachmentStorage } from "../storage/attachment-storage.js";
import { createNotification } from "../notifications/notification-service.js";
import { enqueueNotificationDelivery } from "../notifications/notification-queue.js";
import { recordWorkflowExecutions } from "../workflows/workflow-service.js";
import { enqueueWorkflowExecution } from "../workflows/workflow-queue.js";
import { publishOrganizationEvent } from "../realtime/realtime-bus.js";
import {
  requireAuth,
  requireOrganization,
  type AuthContext,
} from "../auth/auth-middleware.js";

export const taskRouter = Router();

function param(req: Request, name: string): string {
  const value = req.params[name];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

async function projectAccess(
  auth: AuthContext,
  organizationId: string,
  projectId: string,
  write: boolean,
): Promise<"allowed" | "not-found" | "forbidden"> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, organizationId },
    select: { id: true },
  });
  if (!project) return "not-found";

  if (
    auth.organizationRole === OrganizationRole.OWNER ||
    auth.organizationRole === OrganizationRole.PROJECT_MANAGER
  )
    return "allowed";
  if (auth.organizationRole === OrganizationRole.AUDITOR)
    return write ? "forbidden" : "allowed";

  const projectMembership = await prisma.projectMembership.findUnique({
    where: { projectId_userId: { projectId, userId: auth.userId } },
    select: { accessRole: true },
  });
  if (!projectMembership) return "not-found";
  if (
    !write ||
    projectMembership.accessRole === ProjectAccessRole.MANAGER ||
    projectMembership.accessRole === ProjectAccessRole.CONTRIBUTOR
  )
    return "allowed";
  return "forbidden";
}

function sendProjectAccessError(
  result: "not-found" | "forbidden",
  res: Response,
) {
  if (result === "not-found") {
    res.status(404).json({
      error: {
        code: "PROJECT_NOT_FOUND",
        message: "The requested project was not found.",
        requestId: res.locals.requestId,
      },
    });
    return;
  }
  res.status(403).json({
    error: {
      code: "FORBIDDEN",
      message: "Your project access cannot perform this action.",
      requestId: res.locals.requestId,
    },
  });
}

async function canModerateTaskContent(
  auth: AuthContext,
  organizationId: string,
  projectId: string,
): Promise<boolean> {
  if (
    auth.organizationRole === OrganizationRole.OWNER ||
    auth.organizationRole === OrganizationRole.PROJECT_MANAGER
  )
    return true;
  const membership = await prisma.projectMembership.findFirst({
    where: { organizationId, projectId, userId: auth.userId },
    select: { accessRole: true },
  });
  return membership?.accessRole === ProjectAccessRole.MANAGER;
}

function parseCommentBody(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((field) => field !== "body")) return null;
  if (typeof body.body !== "string") return null;
  const text = body.body.trim();
  return text.length >= 1 && text.length <= 2000 ? text : null;
}

interface CommentUserSummary {
  id: string;
  name: string;
  email: string;
}

interface CommentReactionSummary {
  emoji: string;
  count: number;
  reactedByMe: boolean;
}

interface CommentApiShape {
  id: string;
  body: string;
  parentId: string | null;
  authorId: string;
  createdAt: Date;
  updatedAt: Date;
  author: CommentUserSummary;
  mentions: CommentUserSummary[];
  reactions: CommentReactionSummary[];
  canEdit: boolean;
  canDelete: boolean;
  replies: CommentApiShape[];
}

const allowedReactionEmojis = new Set(["👍", "❤️", "🎉", "👀"]);

function parseCommentPayload(value: unknown): {
  body: string;
  parentId: string | null;
  mentionUserIds: string[];
} | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const payload = value as Record<string, unknown>;
  if (
    Object.keys(payload).some(
      (field) => !["body", "parentId", "mentionUserIds"].includes(field),
    )
  )
    return null;
  if (typeof payload.body !== "string") return null;
  const body = payload.body.trim();
  if (body.length < 1 || body.length > 2000) return null;

  let parentId: string | null = null;
  if (
    payload.parentId !== undefined &&
    payload.parentId !== null &&
    payload.parentId !== ""
  ) {
    if (typeof payload.parentId !== "string" || !payload.parentId.trim())
      return null;
    parentId = payload.parentId.trim();
  }

  const mentionUserIds: string[] = [];
  if (payload.mentionUserIds !== undefined) {
    if (!Array.isArray(payload.mentionUserIds)) return null;
    if (payload.mentionUserIds.length > 50) return null;
    for (const mentionUserId of payload.mentionUserIds) {
      if (typeof mentionUserId !== "string" || !mentionUserId.trim())
        return null;
      const userId = mentionUserId.trim();
      if (!mentionUserIds.includes(userId)) mentionUserIds.push(userId);
    }
  }
  return { body, parentId, mentionUserIds };
}

function parseReactionEmoji(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((field) => field !== "emoji")) return null;
  return typeof body.emoji === "string" && allowedReactionEmojis.has(body.emoji)
    ? body.emoji
    : null;
}

function groupCommentReactions(
  reactions: { emoji: string; userId: string }[],
  currentUserId: string,
): CommentReactionSummary[] {
  const grouped = new Map<string, CommentReactionSummary>();
  for (const reaction of reactions) {
    const existing = grouped.get(reaction.emoji);
    if (existing) {
      existing.count += 1;
      existing.reactedByMe ||= reaction.userId === currentUserId;
    } else {
      grouped.set(reaction.emoji, {
        emoji: reaction.emoji,
        count: 1,
        reactedByMe: reaction.userId === currentUserId,
      });
    }
  }
  return [...grouped.values()];
}

function shapeComment(
  comment: {
    id: string;
    body: string;
    parentId: string | null;
    authorId: string;
    createdAt: Date;
    updatedAt: Date;
    author: CommentUserSummary;
    mentions: { user: { user: CommentUserSummary } }[];
    reactions: { emoji: string; userId: string }[];
  },
  currentUserId: string,
  canEdit: boolean,
  canDelete: boolean,
): CommentApiShape {
  return {
    id: comment.id,
    body: comment.body,
    parentId: comment.parentId,
    authorId: comment.authorId,
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt,
    author: comment.author,
    mentions: comment.mentions.map((mention) => mention.user.user),
    reactions: groupCommentReactions(comment.reactions, currentUserId),
    canEdit,
    canDelete,
    replies: [],
  };
}

function sendTaskNotFound(res: Response) {
  res.status(404).json({
    error: {
      code: "TASK_NOT_FOUND",
      message: "The requested task was not found in this project.",
      requestId: res.locals.requestId,
    },
  });
}

const maxAttachmentSizeBytes = 10 * 1024 * 1024;
const allowedAttachmentContentTypes = new Set([
  "application/pdf",
  "application/zip",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
  "text/csv",
  "text/plain",
]);
const previewableAttachmentContentTypes = new Set([
  "application/pdf",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
  "text/plain",
]);

const attachmentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxAttachmentSizeBytes, files: 1 },
});

function uploadAttachmentFile(req: Request, res: Response, next: NextFunction) {
  attachmentUpload.single("file")(req, res, (error: unknown) => {
    if (error) {
      const tooLarge =
        error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE";
      res.status(tooLarge ? 413 : 400).json({
        error: {
          code: tooLarge ? "FILE_TOO_LARGE" : "INVALID_FILE",
          message: tooLarge
            ? "The attachment exceeds the 10 MB size limit."
            : "Provide one valid attachment file.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    next();
  });
}

function sanitizeAttachmentFileName(originalName: string): string {
  const baseName = originalName.split(/[\\/]/).pop() ?? "";
  const sanitized = baseName
    .replace(/[^a-zA-Z0-9._\- ]+/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 180);
  return sanitized && sanitized !== "." ? sanitized : "attachment";
}

function shapeAttachment(
  attachment: {
    id: string;
    fileName: string;
    contentType: string;
    sizeBytes: bigint;
    createdAt: Date;
    uploadedById: string;
    uploadedBy: { id: string; name: string; email: string };
  },
  canDelete: boolean,
) {
  return {
    id: attachment.id,
    fileName: attachment.fileName,
    contentType: attachment.contentType,
    sizeBytes: Number(attachment.sizeBytes),
    createdAt: attachment.createdAt,
    uploadedById: attachment.uploadedById,
    uploadedBy: attachment.uploadedBy,
    canDelete,
  };
}

function sendAttachmentNotFound(res: Response) {
  res.status(404).json({
    error: {
      code: "ATTACHMENT_NOT_FOUND",
      message: "The requested attachment was not found on this task.",
      requestId: res.locals.requestId,
    },
  });
}

taskRouter.get(
  "/:organizationId/tasks",
  requireAuth,
  requireOrganization,
  async (_req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(_req, "organizationId");
    const role = auth.organizationRole;
    const canSeeAllProjects =
      role === OrganizationRole.OWNER ||
      role === OrganizationRole.PROJECT_MANAGER ||
      role === OrganizationRole.AUDITOR;
    const tasks = await prisma.task.findMany({
      where: {
        organizationId,
        assigneeId: auth.userId,
        ...(canSeeAllProjects
          ? {}
          : { project: { memberships: { some: { userId: auth.userId } } } }),
      },
      select: {
        id: true,
        title: true,
        status: true,
        priority: true,
        startDate: true,
        dueDate: true,
        completedAt: true,
        version: true,
        updatedAt: true,
        project: {
          select: {
            id: true,
            name: true,
            memberships: {
              where: { userId: auth.userId },
              select: { accessRole: true },
            },
          },
        },
      },
      orderBy: [
        { dueDate: { sort: "asc", nulls: "last" } },
        { updatedAt: "desc" },
      ],
    });

    const now = new Date();
    const todayKey = now.toISOString().slice(0, 10);
    const summary = {
      total: tasks.length,
      dueToday: tasks.filter(
        (task) =>
          task.status !== TaskStatus.DONE &&
          task.dueDate !== null &&
          task.dueDate.toISOString().slice(0, 10) === todayKey,
      ).length,
      overdue: tasks.filter(
        (task) =>
          task.status !== TaskStatus.DONE &&
          task.dueDate !== null &&
          task.dueDate.toISOString().slice(0, 10) < todayKey,
      ).length,
      inProgress: tasks.filter(
        (task) =>
          task.status === TaskStatus.IN_PROGRESS ||
          task.status === TaskStatus.IN_REVIEW ||
          task.status === TaskStatus.BLOCKED,
      ).length,
      completed: tasks.filter((task) => task.status === TaskStatus.DONE).length,
    };

    res.status(200).json({
      data: {
        summary,
        tasks: tasks.map((task) => ({
          id: task.id,
          title: task.title,
          status: task.status,
          priority: task.priority,
          startDate: task.startDate,
          dueDate: task.dueDate,
          completedAt: task.completedAt,
          version: task.version,
          updatedAt: task.updatedAt,
          project: { id: task.project.id, name: task.project.name },
          canUpdate:
            role === OrganizationRole.OWNER ||
            role === OrganizationRole.PROJECT_MANAGER ||
            (role === OrganizationRole.TEAM_MEMBER &&
              task.project.memberships.some(
                (membership) =>
                  membership.accessRole === ProjectAccessRole.MANAGER ||
                  membership.accessRole === ProjectAccessRole.CONTRIBUTOR,
              )),
        })),
      },
    });
  },
);

function parseDateOnly(value: unknown): Date | null | undefined {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return undefined;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
    ? date
    : undefined;
}

interface MilestonePayload {
  name?: string;
  description?: string | null;
  status?: MilestoneStatus;
  ownerId?: string | null;
  startDate?: Date | null;
  dueDate?: Date | null;
  expectedVersion?: number;
}

function parseMilestonePayload(
  value: unknown,
  isCreate: boolean,
): MilestonePayload | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const payload = value as Record<string, unknown>;
  const allowedFields = isCreate
    ? ["name", "description", "status", "ownerId", "startDate", "dueDate"]
    : [
        "name",
        "description",
        "status",
        "ownerId",
        "startDate",
        "dueDate",
        "expectedVersion",
      ];
  if (Object.keys(payload).some((field) => !allowedFields.includes(field)))
    return null;

  const parsed: MilestonePayload = {};
  if ("name" in payload) {
    if (typeof payload.name !== "string") return null;
    const name = payload.name.trim();
    if (!name || name.length > 160) return null;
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
  if ("status" in payload) {
    const status = Object.values(MilestoneStatus).find(
      (candidate) => candidate === payload.status,
    );
    if (!status) return null;
    parsed.status = status;
  }
  if ("ownerId" in payload) {
    if (payload.ownerId === null || payload.ownerId === "") {
      parsed.ownerId = null;
    } else if (typeof payload.ownerId === "string" && payload.ownerId.trim()) {
      parsed.ownerId = payload.ownerId.trim();
    } else {
      return null;
    }
  }
  if ("startDate" in payload) {
    const startDate = parseDateOnly(payload.startDate);
    if (startDate === undefined) return null;
    parsed.startDate = startDate;
  }
  if ("dueDate" in payload) {
    const dueDate = parseDateOnly(payload.dueDate);
    if (dueDate === undefined) return null;
    parsed.dueDate = dueDate;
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
      !("status" in payload) &&
      !("ownerId" in payload) &&
      !("startDate" in payload) &&
      !("dueDate" in payload)
    )
      return null;
  }
  return parsed;
}

function shapeMilestone(
  milestone: {
    id: string;
    name: string;
    description: string | null;
    status: MilestoneStatus;
    startDate: Date | null;
    dueDate: Date | null;
    completedAt: Date | null;
    position: number;
    version: number;
    createdAt: Date;
    updatedAt: Date;
    owner: {
      user: { id: string; name: string; email: string };
    } | null;
    project: { id: string; name: string };
    tasks: { status: TaskStatus }[];
  },
  canUpdate: boolean,
) {
  return {
    id: milestone.id,
    name: milestone.name,
    description: milestone.description,
    status: milestone.status,
    startDate: milestone.startDate,
    dueDate: milestone.dueDate,
    completedAt: milestone.completedAt,
    position: milestone.position,
    version: milestone.version,
    createdAt: milestone.createdAt,
    updatedAt: milestone.updatedAt,
    owner: milestone.owner?.user ?? null,
    project: milestone.project,
    counts: {
      tasks: milestone.tasks.length,
      completedTasks: milestone.tasks.filter(
        (task) => task.status === TaskStatus.DONE,
      ).length,
    },
    canUpdate,
  };
}

const milestoneSelect = {
  id: true,
  name: true,
  description: true,
  status: true,
  startDate: true,
  dueDate: true,
  completedAt: true,
  position: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  owner: {
    select: {
      user: { select: { id: true, name: true, email: true } },
    },
  },
  project: { select: { id: true, name: true } },
  tasks: { select: { status: true } },
} as const;

function sendMilestoneNotFound(res: Response) {
  res.status(404).json({
    error: {
      code: "MILESTONE_NOT_FOUND",
      message: "The requested milestone was not found in this project.",
      requestId: res.locals.requestId,
    },
  });
}

async function projectAdminAccess(
  auth: AuthContext,
  organizationId: string,
  projectId: string,
): Promise<"allowed" | "not-found" | "forbidden"> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, organizationId },
    select: { id: true },
  });
  if (!project) return "not-found";
  if (
    auth.organizationRole === OrganizationRole.OWNER ||
    auth.organizationRole === OrganizationRole.PROJECT_MANAGER
  )
    return "allowed";
  if (auth.organizationRole === OrganizationRole.AUDITOR) return "forbidden";

  const membership = await prisma.projectMembership.findUnique({
    where: { projectId_userId: { projectId, userId: auth.userId } },
    select: { accessRole: true },
  });
  if (!membership) return "not-found";
  return membership.accessRole === ProjectAccessRole.MANAGER
    ? "allowed"
    : "forbidden";
}

interface ProjectPayload {
  name?: string;
  description?: string | null;
  status?: ProjectStatus;
  startDate?: Date | null;
  dueDate?: Date | null;
  expectedVersion?: number;
}

function parseProjectPayload(value: unknown): ProjectPayload | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const payload = value as Record<string, unknown>;
  const allowedFields = [
    "name",
    "description",
    "status",
    "startDate",
    "dueDate",
    "expectedVersion",
  ];
  if (Object.keys(payload).some((field) => !allowedFields.includes(field)))
    return null;

  const parsed: ProjectPayload = {};
  if ("name" in payload) {
    if (typeof payload.name !== "string") return null;
    const name = payload.name.trim();
    if (!name || name.length > 120) return null;
    parsed.name = name;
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
  if ("status" in payload) {
    const status = Object.values(ProjectStatus).find(
      (candidate) => candidate === payload.status,
    );
    if (!status) return null;
    parsed.status = status;
  }
  if ("startDate" in payload) {
    const startDate = parseDateOnly(payload.startDate);
    if (startDate === undefined) return null;
    parsed.startDate = startDate;
  }
  if ("dueDate" in payload) {
    const dueDate = parseDateOnly(payload.dueDate);
    if (dueDate === undefined) return null;
    parsed.dueDate = dueDate;
  }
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
    !("status" in payload) &&
    !("startDate" in payload) &&
    !("dueDate" in payload)
  )
    return null;
  return parsed;
}

function parseProjectAccessRole(value: unknown): ProjectAccessRole | undefined {
  return Object.values(ProjectAccessRole).find(
    (candidate) => candidate === value,
  );
}

function shapeProjectMembership(membership: {
  userId: string;
  accessRole: ProjectAccessRole;
  createdAt: Date;
  member: {
    role: OrganizationRole;
    status: MembershipStatus;
    user: { id: string; name: string; email: string };
  };
}) {
  return {
    userId: membership.userId,
    accessRole: membership.accessRole,
    createdAt: membership.createdAt,
    organizationRole: membership.member.role,
    status: membership.member.status,
    user: membership.member.user,
  };
}

const projectMembershipSelect = {
  userId: true,
  accessRole: true,
  createdAt: true,
  member: {
    select: {
      role: true,
      status: true,
      user: { select: { id: true, name: true, email: true } },
    },
  },
} as const;

class BulkTaskUpdateError extends Error {
  constructor(
    readonly kind: "not-found" | "conflict",
    readonly currentVersion?: number,
  ) {
    super(kind);
  }
}

taskRouter.patch(
  "/:organizationId/projects/:projectId/tasks/bulk-status",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const body: unknown = req.body;
    const statusValue =
      typeof body === "object" && body !== null && "status" in body
        ? body.status
        : undefined;
    const entriesValue =
      typeof body === "object" && body !== null && "tasks" in body
        ? body.tasks
        : undefined;
    const status = Object.values(TaskStatus).find(
      (value) => value === statusValue,
    );
    const entries: { id: string; expectedVersion: number }[] = [];
    if (Array.isArray(entriesValue)) {
      for (const entry of entriesValue) {
        if (typeof entry !== "object" || entry === null) continue;
        const id =
          "id" in entry && typeof entry.id === "string" ? entry.id : "";
        const expectedVersion =
          "expectedVersion" in entry ? entry.expectedVersion : undefined;
        if (
          id &&
          Number.isSafeInteger(expectedVersion) &&
          (expectedVersion as number) > 0
        ) {
          entries.push({ id, expectedVersion: expectedVersion as number });
        }
      }
    }
    const uniqueIds = new Set(entries.map((entry) => entry.id));
    if (
      !status ||
      !Array.isArray(entriesValue) ||
      entries.length !== entriesValue.length ||
      entries.length === 0 ||
      entries.length > 100 ||
      uniqueIds.size !== entries.length
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide a valid status and 1–100 unique task IDs with positive expectedVersion values.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    try {
      const result = await prisma.$transaction(async (tx) => {
        const currentTasks = await tx.task.findMany({
          where: {
            organizationId,
            projectId,
            id: { in: entries.map((entry) => entry.id) },
          },
          select: {
            id: true,
            title: true,
            assigneeId: true,
            priority: true,
            status: true,
            version: true,
          },
        });
        const currentById = new Map(
          currentTasks.map((task) => [task.id, task]),
        );

        for (const entry of entries) {
          const current = currentById.get(entry.id);
          if (!current) throw new BulkTaskUpdateError("not-found");
          if (current.version !== entry.expectedVersion) {
            throw new BulkTaskUpdateError("conflict", current.version);
          }
        }

        let updatedCount = 0;
        const workflowExecutionIds: string[] = [];
        for (const entry of entries) {
          const current = currentById.get(entry.id)!;
          if (current.status === status) continue;
          const now = new Date();
          const updated = await tx.task.updateMany({
            where: {
              id: entry.id,
              organizationId,
              projectId,
              version: entry.expectedVersion,
            },
            data: {
              status,
              completedAt: status === TaskStatus.DONE ? now : null,
              version: { increment: 1 },
            },
          });
          if (updated.count !== 1) {
            throw new BulkTaskUpdateError(
              "conflict",
              entry.expectedVersion + 1,
            );
          }
          await tx.activityEvent.create({
            data: {
              organizationId,
              actorId: auth.userId,
              projectId,
              taskId: entry.id,
              action:
                status === TaskStatus.DONE
                  ? ActivityAction.TASK_COMPLETED
                  : ActivityAction.TASK_UPDATED,
              details: {
                previousStatus: current.status,
                status,
                version: entry.expectedVersion + 1,
              },
            },
          });
          workflowExecutionIds.push(
            ...(await recordWorkflowExecutions(
              tx,
              organizationId,
              WorkflowEvent.TASK_STATUS_CHANGED,
              "Task",
              entry.id,
              {
                projectId,
                taskId: entry.id,
                taskTitle: current.title,
                assigneeId: current.assigneeId,
                priority: current.priority,
                status,
                fromStatus: current.status,
                toStatus: status,
                actorId: auth.userId,
              },
            )),
          );
          updatedCount += 1;
        }
        return { updatedCount, workflowExecutionIds };
      });
      await Promise.all(
        result.workflowExecutionIds.map((executionId) =>
          enqueueWorkflowExecution(executionId),
        ),
      );
      if (result.updatedCount > 0) {
        publishOrganizationEvent(organizationId, "TASK_BULK_UPDATED", {
          projectId,
          actorId: auth.userId,
          data: { updatedCount: result.updatedCount, status },
        });
      }
      res.status(200).json({ data: { updatedCount: result.updatedCount } });
    } catch (cause) {
      if (cause instanceof BulkTaskUpdateError) {
        if (cause.kind === "not-found") {
          res.status(404).json({
            error: {
              code: "TASK_NOT_FOUND",
              message: "One or more tasks were not found in this project.",
              requestId: res.locals.requestId,
            },
          });
          return;
        }
        res.status(409).json({
          error: {
            code: "VERSION_CONFLICT",
            message:
              "One or more tasks changed since they were loaded. Refresh and retry with the latest versions.",
            currentVersion: cause.currentVersion,
            requestId: res.locals.requestId,
          },
        });
        return;
      }
      throw cause;
    }
  },
);

taskRouter.get(
  "/:organizationId/projects/:projectId/members",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const access = await projectAccess(auth, organizationId, projectId, false);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const memberships = await prisma.projectMembership.findMany({
      where: { organizationId, projectId },
      select: {
        accessRole: true,
        member: {
          select: {
            status: true,
            user: { select: { id: true, name: true, email: true } },
          },
        },
      },
      orderBy: { createdAt: "asc" },
    });
    res.status(200).json({
      data: {
        members: memberships
          .filter(({ member }) => member.status === MembershipStatus.ACTIVE)
          .map(({ accessRole, member }) => ({
            ...member.user,
            accessRole,
          })),
      },
    });
  },
);

taskRouter.get(
  "/:organizationId/projects/:projectId/memberships",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const access = await projectAccess(auth, organizationId, projectId, false);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const canManage =
      (await projectAdminAccess(auth, organizationId, projectId)) === "allowed";
    const memberships = await prisma.projectMembership.findMany({
      where: { organizationId, projectId },
      orderBy: { createdAt: "asc" },
      select: projectMembershipSelect,
    });
    const currentMemberIds = memberships.map(({ userId }) => userId);
    const eligibleMemberships = await prisma.membership.findMany({
      where: {
        organizationId,
        status: MembershipStatus.ACTIVE,
        userId: { notIn: currentMemberIds },
      },
      orderBy: { user: { name: "asc" } },
      select: {
        role: true,
        user: { select: { id: true, name: true, email: true } },
      },
    });
    res.status(200).json({
      data: {
        memberships: memberships.map(shapeProjectMembership),
        eligibleMembers: eligibleMemberships.map(({ role, user }) => ({
          ...user,
          role,
        })),
        canManage,
      },
    });
  },
);

taskRouter.post(
  "/:organizationId/projects/:projectId/members",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const access = await projectAdminAccess(auth, organizationId, projectId);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const bodyValue: unknown = req.body;
    if (
      typeof bodyValue !== "object" ||
      bodyValue === null ||
      Array.isArray(bodyValue)
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "A project member payload is required.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const body = bodyValue as Record<string, unknown>;
    const accessRole = parseProjectAccessRole(body.accessRole);
    const userId =
      typeof body.userId === "string" && body.userId.trim()
        ? body.userId.trim()
        : undefined;
    if (
      Object.keys(body).some(
        (field) => !["userId", "accessRole"].includes(field),
      ) ||
      !userId ||
      !accessRole
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide userId and a valid project accessRole.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const orgMembership = await tx.membership.findFirst({
        where: {
          organizationId,
          userId,
          status: MembershipStatus.ACTIVE,
        },
        select: { id: true },
      });
      if (!orgMembership) return { kind: "invalid-member" as const };

      const existing = await tx.projectMembership.findUnique({
        where: { projectId_userId: { projectId, userId } },
        select: { id: true },
      });
      if (existing) return { kind: "exists" as const };

      const membership = await tx.projectMembership.create({
        data: { organizationId, projectId, userId, accessRole },
        select: projectMembershipSelect,
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          projectId,
          action: ActivityAction.PROJECT_UPDATED,
          details: { memberAdded: userId, accessRole },
        },
      });
      return { kind: "created" as const, membership };
    });

    if (result.kind === "invalid-member") {
      res.status(400).json({
        error: {
          code: "INVALID_PROJECT_MEMBER",
          message: "The user must be an active member of this organization.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "exists") {
      res.status(409).json({
        error: {
          code: "PROJECT_MEMBER_ALREADY_EXISTS",
          message: "This user is already a member of the project.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(201).json({
      data: { membership: shapeProjectMembership(result.membership) },
    });
  },
);

taskRouter.patch(
  "/:organizationId/projects/:projectId/members/:userId",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const userId = param(req, "userId");
    const access = await projectAdminAccess(auth, organizationId, projectId);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    if (userId === auth.userId) {
      res.status(400).json({
        error: {
          code: "SELF_PROJECT_MEMBERSHIP_CHANGE",
          message: "You cannot change your own project role.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const bodyValue: unknown = req.body;
    const accessRole =
      typeof bodyValue === "object" && bodyValue !== null
        ? parseProjectAccessRole(
            (bodyValue as Record<string, unknown>).accessRole,
          )
        : undefined;
    if (
      !accessRole ||
      typeof bodyValue !== "object" ||
      bodyValue === null ||
      Object.keys(bodyValue as Record<string, unknown>).some(
        (field) => field !== "accessRole",
      )
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide a valid project accessRole.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.projectMembership.findFirst({
        where: { organizationId, projectId, userId },
        select: { id: true, accessRole: true },
      });
      if (!current) return { kind: "not-found" as const };
      const membership = await tx.projectMembership.update({
        where: { projectId_userId: { projectId, userId } },
        data: { accessRole },
        select: projectMembershipSelect,
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          projectId,
          action: ActivityAction.PROJECT_UPDATED,
          details: {
            memberRoleChanged: {
              userId,
              from: current.accessRole,
              to: accessRole,
            },
          },
        },
      });
      return { kind: "updated" as const, membership };
    });

    if (result.kind === "not-found") {
      res.status(404).json({
        error: {
          code: "PROJECT_MEMBER_NOT_FOUND",
          message: "This user is not a member of the project.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(200).json({
      data: { membership: shapeProjectMembership(result.membership) },
    });
  },
);

taskRouter.delete(
  "/:organizationId/projects/:projectId/members/:userId",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const userId = param(req, "userId");
    const access = await projectAdminAccess(auth, organizationId, projectId);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    if (userId === auth.userId) {
      res.status(400).json({
        error: {
          code: "SELF_PROJECT_MEMBERSHIP_CHANGE",
          message: "You cannot remove yourself from this project.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.projectMembership.findFirst({
        where: { organizationId, projectId, userId },
        select: { id: true },
      });
      if (!current) return { kind: "not-found" as const };
      await tx.projectMembership.delete({
        where: { projectId_userId: { projectId, userId } },
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          projectId,
          action: ActivityAction.PROJECT_UPDATED,
          details: { memberRemoved: userId },
        },
      });
      return { kind: "deleted" as const };
    });

    if (result.kind === "not-found") {
      res.status(404).json({
        error: {
          code: "PROJECT_MEMBER_NOT_FOUND",
          message: "This user is not a member of the project.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(200).json({ data: { deleted: true, id: userId } });
  },
);

taskRouter.patch(
  "/:organizationId/projects/:projectId",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const access = await projectAdminAccess(auth, organizationId, projectId);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const payload = parseProjectPayload(req.body);
    if (!payload || payload.expectedVersion === undefined) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide editable project fields and a positive expectedVersion.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const expectedVersion = payload.expectedVersion;

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.project.findFirst({
        where: { id: projectId, organizationId },
        select: {
          id: true,
          name: true,
          description: true,
          status: true,
          startDate: true,
          dueDate: true,
          version: true,
        },
      });
      if (!current) return { kind: "not-found" as const };
      if (current.version !== expectedVersion)
        return {
          kind: "conflict" as const,
          currentVersion: current.version,
        };

      const nextStartDate =
        payload.startDate !== undefined ? payload.startDate : current.startDate;
      const nextDueDate =
        payload.dueDate !== undefined ? payload.dueDate : current.dueDate;
      if (
        nextStartDate &&
        nextDueDate &&
        nextStartDate.getTime() > nextDueDate.getTime()
      )
        return { kind: "invalid-dates" as const };

      const changes: Record<
        string,
        { from: string | null; to: string | null }
      > = {};
      const updateData: {
        name?: string;
        description?: string | null;
        status?: ProjectStatus;
        startDate?: Date | null;
        dueDate?: Date | null;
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
      if (payload.status !== undefined && payload.status !== current.status) {
        updateData.status = payload.status;
        changes.status = { from: current.status, to: payload.status };
      }
      if (
        payload.startDate !== undefined &&
        (payload.startDate?.getTime() ?? null) !==
          (current.startDate?.getTime() ?? null)
      ) {
        updateData.startDate = payload.startDate;
        changes.startDate = {
          from: current.startDate?.toISOString() ?? null,
          to: payload.startDate?.toISOString() ?? null,
        };
      }
      if (
        payload.dueDate !== undefined &&
        (payload.dueDate?.getTime() ?? null) !==
          (current.dueDate?.getTime() ?? null)
      ) {
        updateData.dueDate = payload.dueDate;
        changes.dueDate = {
          from: current.dueDate?.toISOString() ?? null,
          to: payload.dueDate?.toISOString() ?? null,
        };
      }

      if (Object.keys(changes).length === 0)
        return { kind: "unchanged" as const, version: current.version };

      const updated = await tx.project.updateMany({
        where: { id: projectId, organizationId, version: expectedVersion },
        data: updateData,
      });
      if (updated.count !== 1) {
        const latest = await tx.project.findFirst({
          where: { id: projectId, organizationId },
          select: { version: true },
        });
        return {
          kind: "conflict" as const,
          currentVersion: latest?.version,
        };
      }

      const project = await tx.project.findFirstOrThrow({
        where: { id: projectId, organizationId },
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
          tasks: { select: { status: true } },
        },
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          projectId,
          action: ActivityAction.PROJECT_UPDATED,
          details: { changes, version: project.version },
        },
      });
      const workflowExecutionIds =
        "status" in changes
          ? await recordWorkflowExecutions(
              tx,
              organizationId,
              WorkflowEvent.PROJECT_STATUS_CHANGED,
              "Project",
              projectId,
              {
                projectId,
                status: project.status,
                fromStatus: current.status,
                toStatus: project.status,
                actorId: auth.userId,
              },
            )
          : [];
      return { kind: "updated" as const, project, workflowExecutionIds };
    });

    if (result.kind === "not-found") {
      res.status(404).json({
        error: {
          code: "PROJECT_NOT_FOUND",
          message: "The requested project was not found.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "conflict") {
      res.status(409).json({
        error: {
          code: "VERSION_CONFLICT",
          message:
            "The project changed since it was loaded. Refresh and retry with the latest version.",
          currentVersion: result.currentVersion,
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "invalid-dates") {
      res.status(400).json({
        error: {
          code: "INVALID_PROJECT_DATES",
          message: "The due date must be on or after the start date.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "unchanged") {
      res.status(200).json({
        data: { project: { id: projectId, version: result.version } },
      });
      return;
    }
    await Promise.all(
      result.workflowExecutionIds.map((executionId) =>
        enqueueWorkflowExecution(executionId),
      ),
    );
    publishOrganizationEvent(organizationId, "PROJECT_UPDATED", {
      projectId,
      actorId: auth.userId,
      data: { status: result.project.status },
    });
    const completedTasks = result.project.tasks.filter(
      (task) => task.status === TaskStatus.DONE,
    ).length;
    res.status(200).json({
      data: {
        project: {
          id: result.project.id,
          name: result.project.name,
          description: result.project.description,
          status: result.project.status,
          startDate: result.project.startDate,
          dueDate: result.project.dueDate,
          version: result.project.version,
          createdAt: result.project.createdAt,
          updatedAt: result.project.updatedAt,
          ownerName: result.project.createdBy.name,
          totalTasks: result.project.tasks.length,
          completedTasks,
          progress: result.project.tasks.length
            ? Math.round((completedTasks / result.project.tasks.length) * 100)
            : 0,
          canManage: true,
        },
      },
    });
  },
);

taskRouter.get(
  "/:organizationId/projects/:projectId/milestones",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const access = await projectAccess(auth, organizationId, projectId, false);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const canUpdate =
      (await projectAccess(auth, organizationId, projectId, true)) ===
      "allowed";
    const milestones = await prisma.milestone.findMany({
      where: { organizationId, projectId },
      orderBy: [
        { position: "asc" },
        { dueDate: { sort: "asc", nulls: "last" } },
        { createdAt: "asc" },
      ],
      select: milestoneSelect,
    });
    res.status(200).json({
      data: {
        milestones: milestones.map((milestone) =>
          shapeMilestone(milestone, canUpdate),
        ),
        canUpdate,
      },
    });
  },
);

taskRouter.post(
  "/:organizationId/projects/:projectId/milestones",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const payload = parseMilestonePayload(req.body, true);
    if (!payload || !payload.name) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide a milestone name up to 160 characters, optional description up to 2000 characters, valid status, owner, and dates.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (
      payload.startDate &&
      payload.dueDate &&
      payload.startDate.getTime() > payload.dueDate.getTime()
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_MILESTONE_DATES",
          message: "The due date must be on or after the start date.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      if (payload.ownerId) {
        const owner = await tx.projectMembership.findFirst({
          where: {
            organizationId,
            projectId,
            userId: payload.ownerId,
            member: { status: MembershipStatus.ACTIVE },
          },
          select: { id: true },
        });
        if (!owner) return { kind: "invalid-owner" as const };
      }
      const highestPosition = await tx.milestone.aggregate({
        where: { organizationId, projectId },
        _max: { position: true },
      });
      const status = payload.status ?? MilestoneStatus.NOT_STARTED;
      const milestone = await tx.milestone.create({
        data: {
          organizationId,
          projectId,
          ownerId: payload.ownerId ?? null,
          name: payload.name!,
          description: payload.description ?? null,
          status,
          startDate: payload.startDate ?? null,
          dueDate: payload.dueDate ?? null,
          completedAt: status === MilestoneStatus.COMPLETED ? new Date() : null,
          position: (highestPosition._max.position ?? -1) + 1,
        },
        select: milestoneSelect,
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          projectId,
          action: ActivityAction.MILESTONE_CREATED,
          details: {
            milestoneId: milestone.id,
            name: milestone.name,
            status: milestone.status,
            ownerId: payload.ownerId ?? null,
          },
        },
      });
      return { kind: "created" as const, milestone };
    });

    if (result.kind === "invalid-owner") {
      res.status(400).json({
        error: {
          code: "INVALID_MILESTONE_OWNER",
          message: "The milestone owner must be an active project member.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    publishOrganizationEvent(organizationId, "MILESTONE_CREATED", {
      projectId,
      actorId: auth.userId,
      data: { milestoneId: result.milestone.id },
    });
    res.status(201).json({
      data: { milestone: shapeMilestone(result.milestone, true) },
    });
  },
);

taskRouter.patch(
  "/:organizationId/projects/:projectId/milestones/:milestoneId",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const milestoneId = param(req, "milestoneId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const payload = parseMilestonePayload(req.body, false);
    if (!payload || payload.expectedVersion === undefined) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide editable milestone fields and a positive expectedVersion.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const expectedVersion = payload.expectedVersion;

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.milestone.findFirst({
        where: { id: milestoneId, organizationId, projectId },
        select: {
          id: true,
          name: true,
          description: true,
          status: true,
          ownerId: true,
          startDate: true,
          dueDate: true,
          version: true,
        },
      });
      if (!current) return { kind: "not-found" as const };
      if (current.version !== expectedVersion)
        return {
          kind: "conflict" as const,
          currentVersion: current.version,
        };

      const nextStartDate =
        payload.startDate !== undefined ? payload.startDate : current.startDate;
      const nextDueDate =
        payload.dueDate !== undefined ? payload.dueDate : current.dueDate;
      if (
        nextStartDate &&
        nextDueDate &&
        nextStartDate.getTime() > nextDueDate.getTime()
      )
        return { kind: "invalid-dates" as const };

      if (
        payload.ownerId !== undefined &&
        payload.ownerId !== null &&
        payload.ownerId !== current.ownerId
      ) {
        const owner = await tx.projectMembership.findFirst({
          where: {
            organizationId,
            projectId,
            userId: payload.ownerId,
            member: { status: MembershipStatus.ACTIVE },
          },
          select: { id: true },
        });
        if (!owner) return { kind: "invalid-owner" as const };
      }

      const changes: Record<
        string,
        { from: string | null; to: string | null }
      > = {};
      const updateData: {
        name?: string;
        description?: string | null;
        status?: MilestoneStatus;
        ownerId?: string | null;
        startDate?: Date | null;
        dueDate?: Date | null;
        completedAt?: Date | null;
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
      if (payload.status !== undefined && payload.status !== current.status) {
        updateData.status = payload.status;
        updateData.completedAt =
          payload.status === MilestoneStatus.COMPLETED ? new Date() : null;
        changes.status = { from: current.status, to: payload.status };
      }
      if (
        payload.ownerId !== undefined &&
        payload.ownerId !== current.ownerId
      ) {
        updateData.ownerId = payload.ownerId;
        changes.ownerId = { from: current.ownerId, to: payload.ownerId };
      }
      if (
        payload.startDate !== undefined &&
        (payload.startDate?.getTime() ?? null) !==
          (current.startDate?.getTime() ?? null)
      ) {
        updateData.startDate = payload.startDate;
        changes.startDate = {
          from: current.startDate?.toISOString() ?? null,
          to: payload.startDate?.toISOString() ?? null,
        };
      }
      if (
        payload.dueDate !== undefined &&
        (payload.dueDate?.getTime() ?? null) !==
          (current.dueDate?.getTime() ?? null)
      ) {
        updateData.dueDate = payload.dueDate;
        changes.dueDate = {
          from: current.dueDate?.toISOString() ?? null,
          to: payload.dueDate?.toISOString() ?? null,
        };
      }

      if (Object.keys(changes).length === 0)
        return { kind: "unchanged" as const, version: current.version };

      const updated = await tx.milestone.updateMany({
        where: {
          id: milestoneId,
          organizationId,
          projectId,
          version: expectedVersion,
        },
        data: updateData,
      });
      if (updated.count !== 1) {
        const latest = await tx.milestone.findFirst({
          where: { id: milestoneId, organizationId, projectId },
          select: { version: true },
        });
        return {
          kind: "conflict" as const,
          currentVersion: latest?.version,
        };
      }

      const milestone = await tx.milestone.findFirstOrThrow({
        where: { id: milestoneId, organizationId, projectId },
        select: milestoneSelect,
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          projectId,
          action: ActivityAction.MILESTONE_UPDATED,
          details: {
            milestoneId,
            changes,
            version: milestone.version,
          },
        },
      });
      const workflowExecutionIds =
        changes.status?.to === MilestoneStatus.COMPLETED
          ? await recordWorkflowExecutions(
              tx,
              organizationId,
              WorkflowEvent.MILESTONE_COMPLETED,
              "Milestone",
              milestoneId,
              {
                projectId,
                milestoneId,
                status: MilestoneStatus.COMPLETED,
                fromStatus: current.status,
                toStatus: MilestoneStatus.COMPLETED,
                actorId: auth.userId,
              },
            )
          : [];
      return { kind: "updated" as const, milestone, workflowExecutionIds };
    });

    if (result.kind === "not-found") return sendMilestoneNotFound(res);
    if (result.kind === "conflict") {
      res.status(409).json({
        error: {
          code: "VERSION_CONFLICT",
          message:
            "The milestone changed since it was loaded. Refresh and retry with the latest version.",
          currentVersion: result.currentVersion,
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "invalid-dates") {
      res.status(400).json({
        error: {
          code: "INVALID_MILESTONE_DATES",
          message: "The due date must be on or after the start date.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "invalid-owner") {
      res.status(400).json({
        error: {
          code: "INVALID_MILESTONE_OWNER",
          message: "The milestone owner must be an active project member.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "unchanged") {
      res.status(200).json({
        data: {
          milestone: { id: milestoneId, version: result.version },
        },
      });
      return;
    }
    if (result.kind === "updated") {
      await Promise.all(
        result.workflowExecutionIds.map((executionId) =>
          enqueueWorkflowExecution(executionId),
        ),
      );
      publishOrganizationEvent(organizationId, "MILESTONE_UPDATED", {
        projectId,
        actorId: auth.userId,
        data: { milestoneId: result.milestone.id },
      });
    }
    res.status(200).json({
      data: { milestone: shapeMilestone(result.milestone, true) },
    });
  },
);

taskRouter.delete(
  "/:organizationId/projects/:projectId/milestones/:milestoneId",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const milestoneId = param(req, "milestoneId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.milestone.findFirst({
        where: { id: milestoneId, organizationId, projectId },
        select: { id: true, name: true },
      });
      if (!current) return { kind: "not-found" as const };
      const linkedTasks = await tx.task.count({
        where: { organizationId, projectId, milestoneId },
      });
      if (linkedTasks > 0) return { kind: "in-use" as const };

      await tx.milestone.delete({
        where: { id: milestoneId, organizationId, projectId },
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          projectId,
          action: ActivityAction.MILESTONE_UPDATED,
          details: { milestoneDeleted: milestoneId, name: current.name },
        },
      });
      return { kind: "deleted" as const };
    });

    if (result.kind === "not-found") return sendMilestoneNotFound(res);
    if (result.kind === "in-use") {
      res.status(409).json({
        error: {
          code: "MILESTONE_IN_USE",
          message:
            "This milestone still has linked tasks. Reassign or remove those tasks before deleting it.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(200).json({ data: { deleted: true, id: milestoneId } });
  },
);

taskRouter.get(
  "/:organizationId/projects/:projectId/tasks",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const access = await projectAccess(auth, organizationId, projectId, false);
    if (access !== "allowed") return sendProjectAccessError(access, res);
    const canUpdate =
      (await projectAccess(auth, organizationId, projectId, true)) ===
      "allowed";

    const tasks = await prisma.task.findMany({
      where: { organizationId, projectId, parentId: null },
      select: {
        id: true,
        title: true,
        description: true,
        status: true,
        priority: true,
        startDate: true,
        dueDate: true,
        completedAt: true,
        position: true,
        version: true,
        createdAt: true,
        updatedAt: true,
        project: { select: { id: true, name: true } },
        assignee: {
          select: { user: { select: { id: true, name: true, email: true } } },
        },
        _count: { select: { children: true, comments: true } },
      },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    });
    res.status(200).json({
      data: {
        tasks: tasks.map((task) => ({
          ...task,
          assignee: task.assignee?.user ?? null,
          canUpdate,
        })),
      },
    });
  },
);

taskRouter.get(
  "/:organizationId/projects/:projectId/tasks/:taskId",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const taskId = param(req, "taskId");
    const access = await projectAccess(auth, organizationId, projectId, false);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const canUpdate =
      (await projectAccess(auth, organizationId, projectId, true)) ===
      "allowed";
    const task = await prisma.task.findFirst({
      where: { id: taskId, organizationId, projectId },
      select: {
        id: true,
        title: true,
        description: true,
        status: true,
        priority: true,
        startDate: true,
        dueDate: true,
        completedAt: true,
        version: true,
        createdAt: true,
        updatedAt: true,
        parentId: true,
        project: { select: { id: true, name: true } },
        assignee: {
          select: { user: { select: { id: true, name: true, email: true } } },
        },
        createdBy: { select: { id: true, name: true } },
        children: {
          where: { organizationId, projectId },
          orderBy: [{ position: "asc" }, { createdAt: "asc" }],
          select: {
            id: true,
            title: true,
            status: true,
            priority: true,
            dueDate: true,
            version: true,
            assignee: {
              select: {
                user: { select: { id: true, name: true, email: true } },
              },
            },
          },
        },
        _count: {
          select: { comments: true, attachments: true },
        },
      },
    });
    if (!task) {
      res.status(404).json({
        error: {
          code: "TASK_NOT_FOUND",
          message: "The requested task was not found in this project.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const [activity, parent] = await Promise.all([
      prisma.activityEvent.findMany({
        where: { organizationId, projectId, taskId },
        orderBy: { createdAt: "desc" },
        take: 30,
        select: {
          id: true,
          action: true,
          details: true,
          createdAt: true,
          actor: { select: { id: true, name: true } },
        },
      }),
      task.parentId
        ? prisma.task.findFirst({
            where: { id: task.parentId, organizationId, projectId },
            select: { id: true, title: true },
          })
        : Promise.resolve(null),
    ]);

    res.status(200).json({
      data: {
        task: {
          id: task.id,
          title: task.title,
          description: task.description,
          status: task.status,
          priority: task.priority,
          startDate: task.startDate,
          dueDate: task.dueDate,
          completedAt: task.completedAt,
          version: task.version,
          createdAt: task.createdAt,
          updatedAt: task.updatedAt,
          project: task.project,
          assignee: task.assignee?.user ?? null,
          createdBy: task.createdBy,
          parent,
          subtasks: task.children.map((subtask) => ({
            ...subtask,
            assignee: subtask.assignee?.user ?? null,
          })),
          activity,
          counts: {
            subtasks: task.children.length,
            comments: task._count.comments,
            attachments: task._count.attachments,
          },
          canUpdate,
        },
      },
    });
  },
);

taskRouter.patch(
  "/:organizationId/projects/:projectId/tasks/:taskId",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const taskId = param(req, "taskId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const bodyValue: unknown = req.body;
    if (
      typeof bodyValue !== "object" ||
      bodyValue === null ||
      Array.isArray(bodyValue)
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "A task edit payload is required.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const body = bodyValue as Record<string, unknown>;
    const allowedFields = new Set([
      "title",
      "description",
      "status",
      "priority",
      "assigneeId",
      "startDate",
      "dueDate",
      "expectedVersion",
    ]);
    const hasUnknownField = Object.keys(body).some(
      (field) => !allowedFields.has(field),
    );
    const expectedVersion = body.expectedVersion;
    const hasTitle = "title" in body;
    const title =
      typeof body.title === "string" ? body.title.trim() : undefined;
    const hasDescription = "description" in body;
    const description =
      typeof body.description === "string"
        ? body.description.trim() || null
        : body.description;
    const hasStatus = "status" in body;
    const status = Object.values(TaskStatus).find(
      (value) => value === body.status,
    );
    const hasPriority = "priority" in body;
    const priority = Object.values(TaskPriority).find(
      (value) => value === body.priority,
    );
    const hasAssignee = "assigneeId" in body;
    const assigneeId =
      typeof body.assigneeId === "string" && body.assigneeId.trim()
        ? body.assigneeId.trim()
        : body.assigneeId === null || body.assigneeId === ""
          ? null
          : undefined;
    const hasStartDate = "startDate" in body;
    const startDate = hasStartDate ? parseDateOnly(body.startDate) : undefined;
    const hasDueDate = "dueDate" in body;
    const dueDate = hasDueDate ? parseDateOnly(body.dueDate) : undefined;
    const hasEditableField =
      hasTitle ||
      hasDescription ||
      hasStatus ||
      hasPriority ||
      hasAssignee ||
      hasStartDate ||
      hasDueDate;

    if (
      hasUnknownField ||
      !hasEditableField ||
      typeof expectedVersion !== "number" ||
      !Number.isSafeInteger(expectedVersion) ||
      expectedVersion < 1 ||
      (hasTitle && (!title || title.length > 200)) ||
      (hasDescription &&
        description !== null &&
        (typeof description !== "string" || description.length > 5000)) ||
      (hasStatus && !status) ||
      (hasPriority && !priority) ||
      (hasAssignee && assigneeId === undefined) ||
      (hasStartDate && startDate === undefined) ||
      (hasDueDate && dueDate === undefined)
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide editable task fields with a title up to 200 characters, description up to 5000 characters, valid status, priority and dates, and a positive expectedVersion.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.task.findFirst({
        where: { id: taskId, organizationId, projectId },
        select: {
          id: true,
          title: true,
          description: true,
          status: true,
          priority: true,
          assigneeId: true,
          startDate: true,
          dueDate: true,
          completedAt: true,
          version: true,
        },
      });
      if (!current) return { kind: "not-found" as const };
      if (current.version !== expectedVersion)
        return {
          kind: "conflict" as const,
          currentVersion: current.version,
        };

      const nextStartDate = hasStartDate ? startDate! : current.startDate;
      const nextDueDate = hasDueDate ? dueDate! : current.dueDate;
      if (
        nextStartDate &&
        nextDueDate &&
        nextStartDate.getTime() > nextDueDate.getTime()
      )
        return { kind: "invalid-dates" as const };

      if (
        hasAssignee &&
        assigneeId !== null &&
        assigneeId !== current.assigneeId
      ) {
        const assignee = await tx.projectMembership.findFirst({
          where: {
            organizationId,
            projectId,
            userId: assigneeId,
            member: { status: MembershipStatus.ACTIVE },
          },
          select: { id: true },
        });
        if (!assignee) return { kind: "invalid-assignee" as const };
      }

      const changes: Record<
        string,
        { from: string | null; to: string | null }
      > = {};
      const updateData: {
        title?: string;
        description?: string | null;
        status?: TaskStatus;
        priority?: TaskPriority;
        assigneeId?: string | null;
        startDate?: Date | null;
        dueDate?: Date | null;
        completedAt?: Date | null;
        version: { increment: number };
      } = { version: { increment: 1 } };

      if (hasTitle && title !== current.title) {
        updateData.title = title!;
        changes.title = { from: current.title, to: title! };
      }
      if (hasDescription && description !== current.description) {
        updateData.description = description as string | null;
        changes.description = {
          from: current.description,
          to: description as string | null,
        };
      }
      if (hasStatus && status !== current.status) {
        updateData.status = status!;
        updateData.completedAt = status === TaskStatus.DONE ? new Date() : null;
        changes.status = { from: current.status, to: status! };
      }
      if (hasPriority && priority !== current.priority) {
        updateData.priority = priority!;
        changes.priority = { from: current.priority, to: priority! };
      }
      if (hasAssignee && assigneeId !== current.assigneeId) {
        updateData.assigneeId = assigneeId!;
        changes.assigneeId = {
          from: current.assigneeId,
          to: assigneeId!,
        };
      }
      if (
        hasStartDate &&
        (startDate?.getTime() ?? null) !==
          (current.startDate?.getTime() ?? null)
      ) {
        updateData.startDate = startDate!;
        changes.startDate = {
          from: current.startDate?.toISOString() ?? null,
          to: startDate?.toISOString() ?? null,
        };
      }
      if (
        hasDueDate &&
        (dueDate?.getTime() ?? null) !== (current.dueDate?.getTime() ?? null)
      ) {
        updateData.dueDate = dueDate!;
        changes.dueDate = {
          from: current.dueDate?.toISOString() ?? null,
          to: dueDate?.toISOString() ?? null,
        };
      }

      if (Object.keys(changes).length === 0)
        return { kind: "unchanged" as const, version: current.version };

      const updated = await tx.task.updateMany({
        where: {
          id: taskId,
          organizationId,
          projectId,
          version: expectedVersion,
        },
        data: updateData,
      });
      if (updated.count !== 1) {
        const latest = await tx.task.findFirst({
          where: { id: taskId, organizationId, projectId },
          select: { version: true },
        });
        return {
          kind: "conflict" as const,
          currentVersion: latest?.version,
        };
      }

      const task = await tx.task.findFirstOrThrow({
        where: { id: taskId, organizationId, projectId },
        select: { id: true, version: true, updatedAt: true },
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          projectId,
          taskId,
          action: ActivityAction.TASK_UPDATED,
          details: { changes, version: task.version },
        },
      });
      let notificationDeliveryId: string | undefined;
      let notificationDeliveryIds: string[] = [];
      let workflowExecutionIds: string[] = [];
      if ("assigneeId" in changes) {
        await tx.activityEvent.create({
          data: {
            organizationId,
            actorId: auth.userId,
            projectId,
            taskId,
            action: ActivityAction.TASK_ASSIGNED,
            details: {
              previousAssigneeId: current.assigneeId,
              assigneeId,
              version: task.version,
            },
          },
        });
        if (assigneeId) {
          const createdNotification = await createNotification(tx, {
            organizationId,
            recipientUserId: assigneeId,
            actorId: auth.userId,
            projectId,
            taskId,
            type: NotificationType.TASK_ASSIGNED,
            title: "Task assigned to you",
            body: current.title,
            idempotencyKey: `task-assigned:${taskId}:${assigneeId}:v${task.version}`,
          });
          notificationDeliveryId = createdNotification?.deliveryId;
          notificationDeliveryIds = createdNotification?.deliveryIds ?? [];
        }
      }
      if (changes.status?.to === TaskStatus.DONE) {
        await tx.activityEvent.create({
          data: {
            organizationId,
            actorId: auth.userId,
            projectId,
            taskId,
            action: ActivityAction.TASK_COMPLETED,
            details: { version: task.version },
          },
        });
      }
      if ("status" in changes) {
        workflowExecutionIds = await recordWorkflowExecutions(
          tx,
          organizationId,
          WorkflowEvent.TASK_STATUS_CHANGED,
          "Task",
          taskId,
          {
            projectId,
            taskId,
            taskTitle: current.title,
            assigneeId: hasAssignee ? (assigneeId ?? null) : current.assigneeId,
            priority: priority ?? current.priority,
            status: status ?? current.status,
            fromStatus: current.status,
            toStatus: status ?? current.status,
            actorId: auth.userId,
          },
        );
      }
      return {
        kind: "updated" as const,
        task,
        notificationDeliveryId,
        notificationDeliveryIds,
        workflowExecutionIds,
      };
    });

    if (result.kind === "not-found") {
      res.status(404).json({
        error: {
          code: "TASK_NOT_FOUND",
          message: "The requested task was not found.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "conflict") {
      res.status(409).json({
        error: {
          code: "VERSION_CONFLICT",
          message:
            "The task changed since it was loaded. Refresh and retry with the latest version.",
          currentVersion: result.currentVersion,
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "invalid-dates") {
      res.status(400).json({
        error: {
          code: "INVALID_TASK_DATES",
          message: "The due date must be on or after the start date.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "invalid-assignee") {
      res.status(400).json({
        error: {
          code: "INVALID_ASSIGNEE",
          message: "The assignee must be an active member of this project.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "updated") {
      await Promise.all(
        result.notificationDeliveryIds.map((deliveryId) =>
          enqueueNotificationDelivery(deliveryId),
        ),
      );
    }
    if (result.kind === "updated") {
      await Promise.all(
        result.workflowExecutionIds.map((executionId) =>
          enqueueWorkflowExecution(executionId),
        ),
      );
      publishOrganizationEvent(organizationId, "TASK_UPDATED", {
        projectId,
        taskId,
        actorId: auth.userId,
      });
    }
    res.status(200).json({
      data: {
        task: {
          id: taskId,
          version:
            result.kind === "updated" ? result.task.version : result.version,
          ...(result.kind === "updated"
            ? { updatedAt: result.task.updatedAt }
            : {}),
        },
      },
    });
  },
);

taskRouter.post(
  "/:organizationId/projects/:projectId/tasks/:taskId/subtasks",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const taskId = param(req, "taskId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const bodyValue: unknown = req.body;
    if (
      typeof bodyValue !== "object" ||
      bodyValue === null ||
      Array.isArray(bodyValue)
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "A subtask payload is required.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const body = bodyValue as Record<string, unknown>;
    const hasUnknownField = Object.keys(body).some(
      (field) => !["title", "assigneeId"].includes(field),
    );
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const assigneeId =
      typeof body.assigneeId === "string" && body.assigneeId.trim()
        ? body.assigneeId.trim()
        : body.assigneeId === undefined ||
            body.assigneeId === null ||
            body.assigneeId === ""
          ? null
          : undefined;
    if (
      hasUnknownField ||
      !title ||
      title.length > 200 ||
      assigneeId === undefined
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide a subtask title up to 200 characters and valid assigneeId.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const parent = await tx.task.findFirst({
        where: { id: taskId, organizationId, projectId },
        select: { id: true, title: true, parentId: true },
      });
      if (!parent) return { kind: "not-found" as const };
      if (parent.parentId !== null) return { kind: "nested" as const };

      if (assigneeId) {
        const membership = await tx.projectMembership.findFirst({
          where: {
            organizationId,
            projectId,
            userId: assigneeId,
            member: { status: MembershipStatus.ACTIVE },
          },
          select: { id: true },
        });
        if (!membership) return { kind: "invalid-assignee" as const };
      }

      const highestPosition = await tx.task.aggregate({
        where: { organizationId, projectId, parentId: taskId },
        _max: { position: true },
      });
      const subtask = await tx.task.create({
        data: {
          organizationId,
          projectId,
          parentId: taskId,
          assigneeId,
          createdById: auth.userId,
          title,
          status: TaskStatus.TODO,
          priority: TaskPriority.NORMAL,
          position: (highestPosition._max.position ?? -1) + 1,
        },
        select: {
          id: true,
          title: true,
          status: true,
          priority: true,
          dueDate: true,
          version: true,
          assignee: {
            select: { user: { select: { id: true, name: true, email: true } } },
          },
        },
      });
      await tx.activityEvent.createMany({
        data: [
          {
            organizationId,
            actorId: auth.userId,
            projectId,
            taskId: subtask.id,
            action: ActivityAction.TASK_CREATED,
            details: { title: subtask.title, parentTaskId: taskId },
          },
          {
            organizationId,
            actorId: auth.userId,
            projectId,
            taskId,
            action: ActivityAction.TASK_UPDATED,
            details: {
              subtaskCreated: { id: subtask.id, title: subtask.title },
            },
          },
        ],
      });
      const createdNotification = assigneeId
        ? await createNotification(tx, {
            organizationId,
            recipientUserId: assigneeId,
            actorId: auth.userId,
            projectId,
            taskId: subtask.id,
            type: NotificationType.TASK_ASSIGNED,
            title: "Subtask assigned to you",
            body: subtask.title,
            idempotencyKey: `task-assigned:${subtask.id}:${assigneeId}:v1`,
          })
        : null;
      return {
        kind: "created" as const,
        subtask: { ...subtask, assignee: subtask.assignee?.user ?? null },
        notificationDeliveryId: createdNotification?.deliveryId,
        notificationDeliveryIds: createdNotification?.deliveryIds ?? [],
      };
    });

    if (result.kind === "not-found") {
      res.status(404).json({
        error: {
          code: "TASK_NOT_FOUND",
          message: "The parent task was not found in this project.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "nested") {
      res.status(400).json({
        error: {
          code: "NESTED_SUBTASK_NOT_ALLOWED",
          message: "Subtasks can only be added to a parent task.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "invalid-assignee") {
      res.status(400).json({
        error: {
          code: "INVALID_ASSIGNEE",
          message: "The assignee must be an active member of this project.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "created") {
      await Promise.all(
        result.notificationDeliveryIds.map((deliveryId) =>
          enqueueNotificationDelivery(deliveryId),
        ),
      );
    }
    publishOrganizationEvent(organizationId, "TASK_CREATED", {
      projectId,
      taskId: result.subtask.id,
      actorId: auth.userId,
      data: { parentTaskId: taskId },
    });
    res.status(201).json({ data: { subtask: result.subtask } });
  },
);

taskRouter.patch(
  "/:organizationId/projects/:projectId/tasks/:taskId/subtasks/:subtaskId/status",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const taskId = param(req, "taskId");
    const subtaskId = param(req, "subtaskId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const bodyValue: unknown = req.body;
    if (
      typeof bodyValue !== "object" ||
      bodyValue === null ||
      Array.isArray(bodyValue)
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "A subtask status payload is required.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const body = bodyValue as Record<string, unknown>;
    const hasUnknownField = Object.keys(body).some(
      (field) => !["status", "expectedVersion"].includes(field),
    );
    const status =
      body.status === TaskStatus.TODO || body.status === TaskStatus.DONE
        ? body.status
        : undefined;
    const expectedVersion = body.expectedVersion;
    if (
      hasUnknownField ||
      !status ||
      typeof expectedVersion !== "number" ||
      !Number.isSafeInteger(expectedVersion) ||
      expectedVersion < 1
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide status TODO or DONE and a positive expectedVersion.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const parent = await tx.task.findFirst({
        where: { id: taskId, organizationId, projectId },
        select: { id: true, parentId: true },
      });
      if (!parent || parent.parentId !== null)
        return { kind: "not-found" as const };

      const current = await tx.task.findFirst({
        where: {
          id: subtaskId,
          organizationId,
          projectId,
          parentId: taskId,
        },
        select: {
          id: true,
          title: true,
          status: true,
          completedAt: true,
          version: true,
          updatedAt: true,
        },
      });
      if (!current) return { kind: "not-found" as const };
      if (current.version !== expectedVersion)
        return {
          kind: "conflict" as const,
          currentVersion: current.version,
        };
      if (current.status === status)
        return {
          kind: "unchanged" as const,
          subtask: {
            id: current.id,
            title: current.title,
            status: current.status,
            completedAt: current.completedAt,
            version: current.version,
            updatedAt: current.updatedAt,
          },
        };

      const updated = await tx.task.updateMany({
        where: {
          id: subtaskId,
          organizationId,
          projectId,
          parentId: taskId,
          version: expectedVersion,
        },
        data: {
          status,
          completedAt: status === TaskStatus.DONE ? new Date() : null,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        const latest = await tx.task.findFirst({
          where: {
            id: subtaskId,
            organizationId,
            projectId,
            parentId: taskId,
          },
          select: { version: true },
        });
        return {
          kind: "conflict" as const,
          currentVersion: latest?.version,
        };
      }

      const subtask = await tx.task.findFirstOrThrow({
        where: {
          id: subtaskId,
          organizationId,
          projectId,
          parentId: taskId,
        },
        select: {
          id: true,
          title: true,
          status: true,
          completedAt: true,
          version: true,
          updatedAt: true,
        },
      });
      await tx.activityEvent.createMany({
        data: [
          {
            organizationId,
            actorId: auth.userId,
            projectId,
            taskId: subtask.id,
            action:
              status === TaskStatus.DONE
                ? ActivityAction.TASK_COMPLETED
                : ActivityAction.TASK_UPDATED,
            details: {
              previousStatus: current.status,
              status,
              parentTaskId: taskId,
              version: subtask.version,
            },
          },
          {
            organizationId,
            actorId: auth.userId,
            projectId,
            taskId,
            action: ActivityAction.TASK_UPDATED,
            details: {
              subtaskStatusChanged: {
                id: subtask.id,
                title: subtask.title,
                status,
              },
            },
          },
        ],
      });
      return { kind: "updated" as const, subtask };
    });

    if (result.kind === "not-found") {
      res.status(404).json({
        error: {
          code: "SUBTASK_NOT_FOUND",
          message: "The subtask was not found under this parent task.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "conflict") {
      res.status(409).json({
        error: {
          code: "VERSION_CONFLICT",
          message:
            "The subtask changed since it was loaded. Refresh and retry with the latest version.",
          currentVersion: result.currentVersion,
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(200).json({ data: { subtask: result.subtask } });
  },
);

taskRouter.get(
  "/:organizationId/projects/:projectId/tasks/:taskId/comments",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const taskId = param(req, "taskId");
    const access = await projectAccess(auth, organizationId, projectId, false);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const task = await prisma.task.findFirst({
      where: { id: taskId, organizationId, projectId },
      select: { id: true },
    });
    if (!task) return sendTaskNotFound(res);

    const canUpdate =
      (await projectAccess(auth, organizationId, projectId, true)) ===
      "allowed";
    const canModerate = await canModerateTaskContent(
      auth,
      organizationId,
      projectId,
    );
    const comments = await prisma.comment.findMany({
      where: { organizationId, taskId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        body: true,
        parentId: true,
        authorId: true,
        createdAt: true,
        updatedAt: true,
        author: {
          select: { id: true, name: true, email: true },
        },
        mentions: {
          orderBy: { createdAt: "asc" },
          select: {
            user: {
              select: {
                user: { select: { id: true, name: true, email: true } },
              },
            },
          },
        },
        reactions: {
          orderBy: { createdAt: "asc" },
          select: { emoji: true, userId: true },
        },
      },
    });
    const shapedComments = comments.map((comment) =>
      shapeComment(
        comment,
        auth.userId,
        canUpdate && comment.authorId === auth.userId,
        canUpdate && (comment.authorId === auth.userId || canModerate),
      ),
    );
    const topLevelComments = shapedComments
      .filter((comment) => comment.parentId === null)
      .map((comment) => ({
        ...comment,
        replies: shapedComments.filter(
          (reply) => reply.parentId === comment.id,
        ),
      }));
    res.status(200).json({
      data: {
        comments: topLevelComments,
      },
    });
  },
);

taskRouter.post(
  "/:organizationId/projects/:projectId/tasks/:taskId/comments",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const taskId = param(req, "taskId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const payload = parseCommentPayload(req.body);
    if (!payload) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide a comment body up to 2000 characters, optional parentId, and up to 50 mentionUserIds.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const { body, parentId, mentionUserIds } = payload;

    const result = await prisma.$transaction(async (tx) => {
      const task = await tx.task.findFirst({
        where: { id: taskId, organizationId, projectId },
        select: { id: true, title: true, assigneeId: true },
      });
      if (!task) return { kind: "not-found" as const };

      if (parentId) {
        const parent = await tx.comment.findFirst({
          where: { id: parentId, organizationId, taskId },
          select: { id: true, parentId: true },
        });
        if (!parent) return { kind: "invalid-parent" as const };
        if (parent.parentId !== null) return { kind: "nested" as const };
      }

      if (mentionUserIds.length) {
        const memberships = await tx.projectMembership.findMany({
          where: {
            organizationId,
            projectId,
            userId: { in: mentionUserIds },
          },
          select: {
            userId: true,
            member: { select: { status: true } },
          },
        });
        const activeMentionIds = new Set(
          memberships
            .filter(({ member }) => member.status === MembershipStatus.ACTIVE)
            .map(({ userId }) => userId),
        );
        if (mentionUserIds.some((userId) => !activeMentionIds.has(userId)))
          return { kind: "invalid-mention" as const };
      }

      const comment = await tx.comment.create({
        data: {
          organizationId,
          taskId,
          parentId,
          authorId: auth.userId,
          body,
          mentions: {
            create: mentionUserIds.map((userId) => ({ userId })),
          },
        },
        select: {
          id: true,
          body: true,
          parentId: true,
          authorId: true,
          createdAt: true,
          updatedAt: true,
          author: {
            select: { id: true, name: true, email: true },
          },
          mentions: {
            orderBy: { createdAt: "asc" },
            select: {
              user: {
                select: {
                  user: { select: { id: true, name: true, email: true } },
                },
              },
            },
          },
          reactions: {
            orderBy: { createdAt: "asc" },
            select: { emoji: true, userId: true },
          },
        },
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          projectId,
          taskId,
          action: ActivityAction.COMMENT_ADDED,
          details: {
            commentId: comment.id,
            parentId,
            mentionUserIds,
          },
        },
      });

      const notificationDeliveryIds: string[] = [];
      const mentionedUserIds = mentionUserIds.filter(
        (userId) => userId !== auth.userId,
      );
      for (const userId of mentionedUserIds) {
        const createdNotification = await createNotification(tx, {
          organizationId,
          recipientUserId: userId,
          actorId: auth.userId,
          projectId,
          taskId,
          type: NotificationType.TASK_MENTIONED,
          title: "You were mentioned in a comment",
          body: comment.body.slice(0, 200),
          idempotencyKey: `comment-mentioned:${comment.id}:${userId}`,
        });
        if (createdNotification)
          notificationDeliveryIds.push(...createdNotification.deliveryIds);
      }
      if (
        task.assigneeId &&
        task.assigneeId !== auth.userId &&
        !mentionedUserIds.includes(task.assigneeId)
      ) {
        const createdNotification = await createNotification(tx, {
          organizationId,
          recipientUserId: task.assigneeId,
          actorId: auth.userId,
          projectId,
          taskId,
          type: NotificationType.TASK_COMMENT_ADDED,
          title: "New comment on your task",
          body: task.title,
          idempotencyKey: `comment-added:${comment.id}:${task.assigneeId}`,
        });
        if (createdNotification)
          notificationDeliveryIds.push(...createdNotification.deliveryIds);
      }
      return { kind: "created" as const, comment, notificationDeliveryIds };
    });

    if (result.kind === "not-found") return sendTaskNotFound(res);
    if (result.kind === "invalid-parent") {
      res.status(400).json({
        error: {
          code: "INVALID_PARENT_COMMENT",
          message: "The reply parent must be a comment on this task.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "nested") {
      res.status(400).json({
        error: {
          code: "NESTED_COMMENT_NOT_ALLOWED",
          message: "Replies can only be added to top-level comments.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "invalid-mention") {
      res.status(400).json({
        error: {
          code: "INVALID_MENTION",
          message: "Mentioned users must be active members of this project.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "created") {
      await Promise.all(
        result.notificationDeliveryIds.map((deliveryId) =>
          enqueueNotificationDelivery(deliveryId),
        ),
      );
      publishOrganizationEvent(organizationId, "TASK_COMMENT_ADDED", {
        projectId,
        taskId,
        actorId: auth.userId,
        data: { commentId: result.comment.id },
      });
    }
    res.status(201).json({
      data: {
        comment: shapeComment(result.comment, auth.userId, true, true),
      },
    });
  },
);

taskRouter.patch(
  "/:organizationId/projects/:projectId/tasks/:taskId/comments/:commentId",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const taskId = param(req, "taskId");
    const commentId = param(req, "commentId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const body = parseCommentBody(req.body);
    if (!body) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide a comment body up to 2000 characters.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const task = await tx.task.findFirst({
        where: { id: taskId, organizationId, projectId },
        select: { id: true },
      });
      if (!task) return { kind: "task-not-found" as const };

      const current = await tx.comment.findFirst({
        where: { id: commentId, organizationId, taskId },
        select: { id: true, authorId: true },
      });
      if (!current) return { kind: "comment-not-found" as const };
      if (current.authorId !== auth.userId)
        return { kind: "forbidden" as const };

      const comment = await tx.comment.update({
        where: { id: commentId, organizationId, taskId },
        data: { body },
        select: {
          id: true,
          body: true,
          parentId: true,
          authorId: true,
          createdAt: true,
          updatedAt: true,
          author: {
            select: { id: true, name: true, email: true },
          },
          mentions: {
            orderBy: { createdAt: "asc" },
            select: {
              user: {
                select: {
                  user: { select: { id: true, name: true, email: true } },
                },
              },
            },
          },
          reactions: {
            orderBy: { createdAt: "asc" },
            select: { emoji: true, userId: true },
          },
        },
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          projectId,
          taskId,
          action: ActivityAction.TASK_UPDATED,
          details: { commentUpdated: comment.id },
        },
      });
      return { kind: "updated" as const, comment };
    });

    if (result.kind === "task-not-found") return sendTaskNotFound(res);
    if (result.kind === "comment-not-found") {
      res.status(404).json({
        error: {
          code: "COMMENT_NOT_FOUND",
          message: "The requested comment was not found on this task.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "forbidden") {
      res.status(403).json({
        error: {
          code: "FORBIDDEN",
          message: "Only the comment author can edit this comment.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(200).json({
      data: {
        comment: shapeComment(result.comment, auth.userId, true, true),
      },
    });
  },
);

taskRouter.delete(
  "/:organizationId/projects/:projectId/tasks/:taskId/comments/:commentId",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const taskId = param(req, "taskId");
    const commentId = param(req, "commentId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const canModerate = await canModerateTaskContent(
      auth,
      organizationId,
      projectId,
    );
    const result = await prisma.$transaction(async (tx) => {
      const task = await tx.task.findFirst({
        where: { id: taskId, organizationId, projectId },
        select: { id: true },
      });
      if (!task) return { kind: "task-not-found" as const };

      const current = await tx.comment.findFirst({
        where: { id: commentId, organizationId, taskId },
        select: { id: true, authorId: true },
      });
      if (!current) return { kind: "comment-not-found" as const };
      if (current.authorId !== auth.userId && !canModerate)
        return { kind: "forbidden" as const };

      await tx.comment.delete({
        where: { id: commentId, organizationId, taskId },
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          projectId,
          taskId,
          action: ActivityAction.TASK_UPDATED,
          details: { commentDeleted: commentId },
        },
      });
      return { kind: "deleted" as const };
    });

    if (result.kind === "task-not-found") return sendTaskNotFound(res);
    if (result.kind === "comment-not-found") {
      res.status(404).json({
        error: {
          code: "COMMENT_NOT_FOUND",
          message: "The requested comment was not found on this task.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "forbidden") {
      res.status(403).json({
        error: {
          code: "FORBIDDEN",
          message: "You cannot delete this comment.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(200).json({ data: { deleted: true, id: commentId } });
  },
);

taskRouter.put(
  "/:organizationId/projects/:projectId/tasks/:taskId/comments/:commentId/reactions",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const taskId = param(req, "taskId");
    const commentId = param(req, "commentId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const emoji = parseReactionEmoji(req.body);
    if (!emoji) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide a supported reaction emoji.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const task = await tx.task.findFirst({
        where: { id: taskId, organizationId, projectId },
        select: { id: true },
      });
      if (!task) return { kind: "task-not-found" as const };
      const comment = await tx.comment.findFirst({
        where: { id: commentId, organizationId, taskId },
        select: { id: true },
      });
      if (!comment) return { kind: "comment-not-found" as const };

      await tx.commentReaction.upsert({
        where: {
          commentId_userId_emoji: {
            commentId,
            userId: auth.userId,
            emoji,
          },
        },
        create: {
          organizationId,
          commentId,
          userId: auth.userId,
          emoji,
        },
        update: {},
      });
      const reactions = await tx.commentReaction.findMany({
        where: { organizationId, commentId },
        orderBy: { createdAt: "asc" },
        select: { emoji: true, userId: true },
      });
      return {
        kind: "updated" as const,
        reactions: groupCommentReactions(reactions, auth.userId),
      };
    });

    if (result.kind === "task-not-found") return sendTaskNotFound(res);
    if (result.kind === "comment-not-found") {
      res.status(404).json({
        error: {
          code: "COMMENT_NOT_FOUND",
          message: "The requested comment was not found on this task.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(200).json({
      data: { commentId, reactions: result.reactions },
    });
  },
);

taskRouter.delete(
  "/:organizationId/projects/:projectId/tasks/:taskId/comments/:commentId/reactions",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const taskId = param(req, "taskId");
    const commentId = param(req, "commentId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const emoji = parseReactionEmoji(req.body);
    if (!emoji) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide a supported reaction emoji.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const task = await tx.task.findFirst({
        where: { id: taskId, organizationId, projectId },
        select: { id: true },
      });
      if (!task) return { kind: "task-not-found" as const };
      const comment = await tx.comment.findFirst({
        where: { id: commentId, organizationId, taskId },
        select: { id: true },
      });
      if (!comment) return { kind: "comment-not-found" as const };

      await tx.commentReaction.deleteMany({
        where: {
          organizationId,
          commentId,
          userId: auth.userId,
          emoji,
        },
      });
      const reactions = await tx.commentReaction.findMany({
        where: { organizationId, commentId },
        orderBy: { createdAt: "asc" },
        select: { emoji: true, userId: true },
      });
      return {
        kind: "updated" as const,
        reactions: groupCommentReactions(reactions, auth.userId),
      };
    });

    if (result.kind === "task-not-found") return sendTaskNotFound(res);
    if (result.kind === "comment-not-found") {
      res.status(404).json({
        error: {
          code: "COMMENT_NOT_FOUND",
          message: "The requested comment was not found on this task.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(200).json({
      data: { commentId, reactions: result.reactions },
    });
  },
);

taskRouter.get(
  "/:organizationId/projects/:projectId/tasks/:taskId/attachments",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const taskId = param(req, "taskId");
    const access = await projectAccess(auth, organizationId, projectId, false);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const task = await prisma.task.findFirst({
      where: { id: taskId, organizationId, projectId },
      select: { id: true },
    });
    if (!task) return sendTaskNotFound(res);

    const canUpdate =
      (await projectAccess(auth, organizationId, projectId, true)) ===
      "allowed";
    const canModerate = await canModerateTaskContent(
      auth,
      organizationId,
      projectId,
    );
    const attachments = await prisma.attachment.findMany({
      where: { organizationId, taskId },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        fileName: true,
        contentType: true,
        sizeBytes: true,
        createdAt: true,
        uploadedById: true,
        uploadedBy: {
          select: { id: true, name: true, email: true },
        },
      },
    });
    res.status(200).json({
      data: {
        attachments: attachments.map((attachment) =>
          shapeAttachment(
            attachment,
            canUpdate &&
              (attachment.uploadedById === auth.userId || canModerate),
          ),
        ),
      },
    });
  },
);

taskRouter.post(
  "/:organizationId/projects/:projectId/tasks/:taskId/attachments",
  requireAuth,
  requireOrganization,
  uploadAttachmentFile,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const taskId = param(req, "taskId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const file = req.file;
    if (!file) {
      res.status(400).json({
        error: {
          code: "INVALID_FILE",
          message: "Provide one attachment file.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (!allowedAttachmentContentTypes.has(file.mimetype)) {
      res.status(400).json({
        error: {
          code: "INVALID_FILE_TYPE",
          message:
            "Supported attachments are PDF, ZIP, PNG, JPEG, GIF, WebP, CSV, and plain text files.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const task = await prisma.task.findFirst({
      where: { id: taskId, organizationId, projectId },
      select: { id: true },
    });
    if (!task) return sendTaskNotFound(res);

    const fileName = sanitizeAttachmentFileName(file.originalname);
    const objectKey = `${organizationId}/${projectId}/${taskId}/${randomUUID()}-${fileName}`;
    const storage = getAttachmentStorage();
    try {
      await storage.put(objectKey, file.buffer, file.mimetype);
    } catch {
      res.status(502).json({
        error: {
          code: "STORAGE_UNAVAILABLE",
          message: "Attachment storage is currently unavailable.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    try {
      const attachment = await prisma.$transaction(async (tx) => {
        const created = await tx.attachment.create({
          data: {
            organizationId,
            taskId,
            uploadedById: auth.userId,
            fileName,
            contentType: file.mimetype,
            sizeBytes: BigInt(file.size),
            objectKey,
          },
          select: {
            id: true,
            fileName: true,
            contentType: true,
            sizeBytes: true,
            createdAt: true,
            uploadedById: true,
            uploadedBy: {
              select: { id: true, name: true, email: true },
            },
          },
        });
        await tx.activityEvent.create({
          data: {
            organizationId,
            actorId: auth.userId,
            projectId,
            taskId,
            action: ActivityAction.ATTACHMENT_ADDED,
            details: {
              attachmentId: created.id,
              fileName: created.fileName,
              sizeBytes: file.size,
            },
          },
        });
        return created;
      });
      publishOrganizationEvent(organizationId, "ATTACHMENT_ADDED", {
        projectId,
        taskId,
        actorId: auth.userId,
        data: { attachmentId: attachment.id },
      });
      res.status(201).json({
        data: { attachment: shapeAttachment(attachment, true) },
      });
    } catch (cause) {
      await storage.delete(objectKey).catch(() => undefined);
      throw cause;
    }
  },
);

taskRouter.get(
  "/:organizationId/projects/:projectId/tasks/:taskId/attachments/:attachmentId/download",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const taskId = param(req, "taskId");
    const attachmentId = param(req, "attachmentId");
    const auth = res.locals.auth as AuthContext;
    const access = await projectAccess(auth, organizationId, projectId, false);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const task = await prisma.task.findFirst({
      where: { id: taskId, organizationId, projectId },
      select: { id: true },
    });
    if (!task) return sendTaskNotFound(res);

    const attachment = await prisma.attachment.findFirst({
      where: { id: attachmentId, organizationId, taskId },
      select: {
        fileName: true,
        contentType: true,
        sizeBytes: true,
        objectKey: true,
      },
    });
    if (!attachment) return sendAttachmentNotFound(res);

    let stream;
    try {
      stream = await getAttachmentStorage().get(attachment.objectKey);
    } catch {
      res.status(404).json({
        error: {
          code: "ATTACHMENT_DATA_NOT_FOUND",
          message: "The attachment file data was not found.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const inline =
      req.query.inline === "1" &&
      previewableAttachmentContentTypes.has(attachment.contentType);
    const safeFileName = attachment.fileName.replace(/"/g, "");
    res
      .status(200)
      .setHeader("Content-Type", attachment.contentType)
      .setHeader("Content-Length", Number(attachment.sizeBytes))
      .setHeader(
        "Content-Disposition",
        `${inline ? "inline" : "attachment"}; filename="${safeFileName}"`,
      )
      .setHeader("X-Content-Type-Options", "nosniff");
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  },
);

taskRouter.delete(
  "/:organizationId/projects/:projectId/tasks/:taskId/attachments/:attachmentId",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const taskId = param(req, "taskId");
    const attachmentId = param(req, "attachmentId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const task = await prisma.task.findFirst({
      where: { id: taskId, organizationId, projectId },
      select: { id: true },
    });
    if (!task) return sendTaskNotFound(res);

    const attachment = await prisma.attachment.findFirst({
      where: { id: attachmentId, organizationId, taskId },
      select: { id: true, uploadedById: true, objectKey: true },
    });
    if (!attachment) return sendAttachmentNotFound(res);

    const canModerate = await canModerateTaskContent(
      auth,
      organizationId,
      projectId,
    );
    if (attachment.uploadedById !== auth.userId && !canModerate) {
      res.status(403).json({
        error: {
          code: "FORBIDDEN",
          message: "You cannot delete this attachment.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    try {
      await getAttachmentStorage().delete(attachment.objectKey);
    } catch {
      res.status(502).json({
        error: {
          code: "STORAGE_UNAVAILABLE",
          message: "Attachment storage is currently unavailable.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    await prisma.$transaction(async (tx) => {
      await tx.attachment.delete({
        where: { id: attachmentId, organizationId, taskId },
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          projectId,
          taskId,
          action: ActivityAction.TASK_UPDATED,
          details: { attachmentDeleted: attachmentId },
        },
      });
    });
    publishOrganizationEvent(organizationId, "ATTACHMENT_DELETED", {
      projectId,
      taskId,
      actorId: auth.userId,
      data: { attachmentId },
    });
    res.status(200).json({ data: { deleted: true, id: attachmentId } });
  },
);

taskRouter.patch(
  "/:organizationId/projects/:projectId/tasks/:taskId/due-date",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const taskId = param(req, "taskId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const body: unknown = req.body;
    const dueDateValue =
      typeof body === "object" && body !== null && "dueDate" in body
        ? body.dueDate
        : undefined;
    const expectedVersion =
      typeof body === "object" && body !== null && "expectedVersion" in body
        ? body.expectedVersion
        : undefined;
    const dueDate = parseDateOnly(dueDateValue);
    if (
      dueDate === undefined ||
      typeof expectedVersion !== "number" ||
      !Number.isSafeInteger(expectedVersion) ||
      expectedVersion < 1
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide a valid YYYY-MM-DD dueDate (or null) and positive expectedVersion.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.task.findFirst({
        where: { id: taskId, organizationId, projectId },
        select: { id: true, dueDate: true, version: true },
      });
      if (!current) return { kind: "not-found" as const };
      if (current.version !== expectedVersion) {
        return { kind: "conflict" as const, currentVersion: current.version };
      }

      const updated = await tx.task.updateMany({
        where: {
          id: taskId,
          organizationId,
          projectId,
          version: expectedVersion,
        },
        data: {
          dueDate,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) return { kind: "conflict" as const };

      const task = await tx.task.findFirstOrThrow({
        where: { id: taskId, organizationId, projectId },
        select: {
          id: true,
          title: true,
          dueDate: true,
          version: true,
          updatedAt: true,
        },
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          projectId,
          taskId,
          action: ActivityAction.TASK_UPDATED,
          details: {
            previousDueDate: current.dueDate?.toISOString() ?? null,
            dueDate: task.dueDate?.toISOString() ?? null,
            version: task.version,
          },
        },
      });
      return { kind: "updated" as const, task };
    });

    if (result.kind === "not-found") {
      res.status(404).json({
        error: {
          code: "TASK_NOT_FOUND",
          message: "The requested task was not found.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "conflict") {
      res.status(409).json({
        error: {
          code: "VERSION_CONFLICT",
          message:
            "The task changed since it was loaded. Refresh and retry with the latest version.",
          currentVersion: result.currentVersion,
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(200).json({ data: { task: result.task } });
  },
);

taskRouter.post(
  "/:organizationId/projects/:projectId/tasks",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const body: unknown = req.body;
    if (typeof body !== "object" || body === null) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "A task payload is required.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const title =
      "title" in body && typeof body.title === "string"
        ? body.title.trim()
        : "";
    const descriptionValue =
      "description" in body ? body.description : undefined;
    const description =
      typeof descriptionValue === "string"
        ? descriptionValue.trim()
        : undefined;
    const priorityValue =
      "priority" in body ? body.priority : TaskPriority.NORMAL;
    const priority = Object.values(TaskPriority).find(
      (value) => value === priorityValue,
    );
    const statusValue = "status" in body ? body.status : TaskStatus.TODO;
    const status = Object.values(TaskStatus).find(
      (value) => value === statusValue,
    );
    const assigneeValue = "assigneeId" in body ? body.assigneeId : undefined;
    const assigneeId =
      typeof assigneeValue === "string" && assigneeValue.trim()
        ? assigneeValue.trim()
        : undefined;
    const milestoneId =
      "milestoneId" in body && typeof body.milestoneId === "string"
        ? body.milestoneId
        : undefined;
    const startDateValue = "startDate" in body ? body.startDate : undefined;
    const dueDateValue = "dueDate" in body ? body.dueDate : undefined;
    const parsedStartDate = parseDateOnly(startDateValue);
    const parsedDueDate = parseDateOnly(dueDateValue);
    const validStartDate =
      startDateValue === undefined || parsedStartDate !== undefined;
    const validDueDate =
      dueDateValue === undefined || parsedDueDate !== undefined;
    const startDate = parsedStartDate ?? null;
    const dueDate = parsedDueDate ?? null;

    if (
      !title ||
      title.length > 200 ||
      (descriptionValue !== undefined &&
        descriptionValue !== null &&
        typeof descriptionValue !== "string") ||
      (description !== undefined && description.length > 5000) ||
      (assigneeValue !== undefined &&
        assigneeValue !== null &&
        typeof assigneeValue !== "string") ||
      !priority ||
      !status ||
      !validStartDate ||
      !validDueDate ||
      (startDate && dueDate && startDate > dueDate)
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide a title up to 200 characters, description up to 5000 characters, valid status and priority, and valid dates with the due date on or after the start date.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    if (milestoneId) {
      const milestone = await prisma.milestone.findFirst({
        where: { id: milestoneId, organizationId, projectId },
        select: { id: true },
      });
      if (!milestone) {
        res.status(400).json({
          error: {
            code: "INVALID_MILESTONE",
            message: "The milestone must belong to this project.",
            requestId: res.locals.requestId,
          },
        });
        return;
      }
    }

    if (assigneeId) {
      const assignee = await prisma.projectMembership.findFirst({
        where: {
          projectId,
          userId: assigneeId,
          organizationId,
        },
        select: { member: { select: { status: true } } },
      });
      if (!assignee || assignee.member.status !== MembershipStatus.ACTIVE) {
        res.status(400).json({
          error: {
            code: "INVALID_ASSIGNEE",
            message: "The assignee must be an active member of this project.",
            requestId: res.locals.requestId,
          },
        });
        return;
      }
    }

    const task = await prisma.$transaction(async (tx) => {
      const highestPosition = await tx.task.aggregate({
        where: { organizationId, projectId, parentId: null },
        _max: { position: true },
      });
      const created = await tx.task.create({
        data: {
          organizationId,
          projectId,
          milestoneId,
          assigneeId,
          createdById: auth.userId,
          title,
          description,
          status,
          priority,
          startDate,
          dueDate,
          completedAt: status === TaskStatus.DONE ? new Date() : null,
          position: (highestPosition._max.position ?? -1) + 1,
        },
        select: {
          id: true,
          title: true,
          description: true,
          status: true,
          priority: true,
          startDate: true,
          dueDate: true,
          completedAt: true,
          version: true,
          position: true,
          createdAt: true,
          project: { select: { id: true, name: true } },
          assignee: {
            select: { user: { select: { id: true, name: true, email: true } } },
          },
        },
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          projectId,
          taskId: created.id,
          action: ActivityAction.TASK_CREATED,
          details: {
            title: created.title,
            status: created.status,
            priority: created.priority,
            assigneeId: assigneeId ?? null,
            startDate: created.startDate?.toISOString() ?? null,
            dueDate: created.dueDate?.toISOString() ?? null,
          },
        },
      });
      const createdNotification = assigneeId
        ? await createNotification(tx, {
            organizationId,
            recipientUserId: assigneeId,
            actorId: auth.userId,
            projectId,
            taskId: created.id,
            type: NotificationType.TASK_ASSIGNED,
            title: "Task assigned to you",
            body: created.title,
            idempotencyKey: `task-assigned:${created.id}:${assigneeId}:v1`,
          })
        : null;
      const workflowExecutionIds = await recordWorkflowExecutions(
        tx,
        organizationId,
        WorkflowEvent.TASK_CREATED,
        "Task",
        created.id,
        {
          projectId,
          taskId: created.id,
          taskTitle: created.title,
          assigneeId: assigneeId ?? null,
          priority: created.priority,
          status: created.status,
          toStatus: created.status,
          actorId: auth.userId,
        },
      );
      return {
        task: created,
        notificationDeliveryId: createdNotification?.deliveryId,
        notificationDeliveryIds: createdNotification?.deliveryIds ?? [],
        workflowExecutionIds,
      };
    });
    await Promise.all(
      task.notificationDeliveryIds.map((deliveryId) =>
        enqueueNotificationDelivery(deliveryId),
      ),
    );
    await Promise.all(
      task.workflowExecutionIds.map((executionId) =>
        enqueueWorkflowExecution(executionId),
      ),
    );
    publishOrganizationEvent(organizationId, "TASK_CREATED", {
      projectId,
      taskId: task.task.id,
      actorId: auth.userId,
      data: { title: task.task.title },
    });
    res.status(201).json({
      data: {
        task: { ...task.task, assignee: task.task.assignee?.user ?? null },
      },
    });
  },
);

taskRouter.patch(
  "/:organizationId/projects/:projectId/tasks/:taskId/status",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = param(req, "organizationId");
    const projectId = param(req, "projectId");
    const taskId = param(req, "taskId");
    const access = await projectAccess(auth, organizationId, projectId, true);
    if (access !== "allowed") return sendProjectAccessError(access, res);

    const body: unknown = req.body;
    const statusValue =
      typeof body === "object" && body !== null && "status" in body
        ? body.status
        : undefined;
    const expectedVersion =
      typeof body === "object" && body !== null && "expectedVersion" in body
        ? body.expectedVersion
        : undefined;
    const status = Object.values(TaskStatus).find(
      (value) => value === statusValue,
    );
    if (
      !status ||
      !Number.isSafeInteger(expectedVersion) ||
      (expectedVersion as number) < 1
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "A valid status and positive expectedVersion are required.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.task.findFirst({
        where: { id: taskId, organizationId, projectId },
        select: {
          id: true,
          title: true,
          assigneeId: true,
          priority: true,
          status: true,
          version: true,
        },
      });
      if (!current) return { kind: "not-found" as const };
      if (current.version !== expectedVersion) {
        return { kind: "conflict" as const, currentVersion: current.version };
      }

      const now = new Date();
      const updated = await tx.task.updateMany({
        where: {
          id: taskId,
          organizationId,
          projectId,
          version: expectedVersion as number,
        },
        data: {
          status,
          completedAt: status === TaskStatus.DONE ? now : null,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) return { kind: "conflict" as const };

      const task = await tx.task.findFirstOrThrow({
        where: { id: taskId, organizationId, projectId },
        select: {
          id: true,
          title: true,
          status: true,
          completedAt: true,
          version: true,
          updatedAt: true,
        },
      });
      await tx.activityEvent.create({
        data: {
          organizationId,
          actorId: auth.userId,
          projectId,
          taskId,
          action:
            status === TaskStatus.DONE
              ? ActivityAction.TASK_COMPLETED
              : ActivityAction.TASK_UPDATED,
          details: {
            previousStatus: current.status,
            status,
            version: task.version,
          },
        },
      });
      const workflowExecutionIds =
        current.status !== status
          ? await recordWorkflowExecutions(
              tx,
              organizationId,
              WorkflowEvent.TASK_STATUS_CHANGED,
              "Task",
              taskId,
              {
                projectId,
                taskId,
                taskTitle: current.title,
                assigneeId: current.assigneeId,
                priority: current.priority,
                status,
                fromStatus: current.status,
                toStatus: status,
                actorId: auth.userId,
              },
            )
          : [];
      return { kind: "updated" as const, task, workflowExecutionIds };
    });

    if (result.kind === "updated") {
      await Promise.all(
        result.workflowExecutionIds.map((executionId) =>
          enqueueWorkflowExecution(executionId),
        ),
      );
      publishOrganizationEvent(organizationId, "TASK_STATUS_CHANGED", {
        projectId,
        taskId,
        actorId: auth.userId,
        data: { status },
      });
    }

    if (result.kind === "not-found") {
      res.status(404).json({
        error: {
          code: "TASK_NOT_FOUND",
          message: "The requested task was not found.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (result.kind === "conflict") {
      res.status(409).json({
        error: {
          code: "VERSION_CONFLICT",
          message:
            "The task changed since it was loaded. Refresh and retry with the latest version.",
          currentVersion: result.currentVersion,
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    res.status(200).json({ data: { task: result.task } });
  },
);
