import {
  ExportFormat,
  ExportJobStatus,
  ExportJobType,
  OrganizationRole,
  Prisma,
} from "@prisma/client";
import { Router, type Request, type Response } from "express";
import { prisma } from "../db/prisma.js";
import {
  requireAuth,
  requireOrganization,
  type AuthContext,
} from "../auth/auth-middleware.js";
import { parseExportFilters } from "../exports/export-service.js";
import { enqueueExportJob } from "../exports/export-queue.js";
import { getAttachmentStorage } from "../storage/attachment-storage.js";

export const exportsRouter = Router();

function param(req: Request, name: string): string {
  const value = req.params[name];
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

function canViewAllExports(auth: AuthContext): boolean {
  return (
    auth.organizationRole === OrganizationRole.OWNER ||
    auth.organizationRole === OrganizationRole.PROJECT_MANAGER ||
    auth.organizationRole === OrganizationRole.AUDITOR
  );
}

const exportSelect = {
  id: true,
  type: true,
  format: true,
  status: true,
  filters: true,
  fileName: true,
  contentType: true,
  sizeBytes: true,
  error: true,
  expiresAt: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
  requestedBy: { select: { id: true, name: true, email: true } },
} as const;

function shapeExportJob(job: {
  id: string;
  type: ExportJobType;
  format: ExportFormat;
  status: ExportJobStatus;
  filters: unknown;
  fileName: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  error: string | null;
  expiresAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  requestedBy: { id: string; name: string; email: string };
}) {
  return {
    id: job.id,
    type: job.type,
    format: job.format,
    status: job.status,
    filters: job.filters,
    fileName: job.fileName,
    contentType: job.contentType,
    sizeBytes: job.sizeBytes,
    error: job.error,
    expiresAt: job.expiresAt,
    completedAt: job.completedAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    requestedBy: job.requestedBy,
  };
}

function sendExportNotFound(res: Response) {
  res.status(404).json({
    error: {
      code: "EXPORT_JOB_NOT_FOUND",
      message: "The requested export was not found.",
      requestId: res.locals.requestId,
    },
  });
}

async function findVisibleExport(
  organizationId: string,
  exportId: string,
  auth: AuthContext,
) {
  const job = await prisma.exportJob.findFirst({
    where: { id: exportId, organizationId },
    select: { ...exportSelect, objectKey: true, requestedById: true },
  });
  if (!job) return null;
  if (!canViewAllExports(auth) && job.requestedById !== auth.userId)
    return null;
  return job;
}

exportsRouter.post(
  "/:organizationId/exports",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = auth.organizationId!;
    const bodyValue: unknown = req.body;
    if (
      typeof bodyValue !== "object" ||
      bodyValue === null ||
      Array.isArray(bodyValue) ||
      Object.keys(bodyValue as Record<string, unknown>).some(
        (field) => !["type", "format", "filters"].includes(field),
      )
    ) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message: "Provide export type, format, and optional filters.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const body = bodyValue as Record<string, unknown>;
    const type = Object.values(ExportJobType).find(
      (candidate) => candidate === body.type,
    );
    const format = Object.values(ExportFormat).find(
      (candidate) => candidate === body.format,
    );
    const filters = parseExportFilters(body.filters);
    if (!type || !format || !filters) {
      res.status(400).json({
        error: {
          code: "INVALID_REQUEST",
          message:
            "Provide type TASKS or ACTIVITY, format CSV or JSON, and valid filters.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }

    const job = await prisma.exportJob.create({
      data: {
        organizationId,
        requestedById: auth.userId,
        type,
        format,
        filters: filters as Prisma.InputJsonValue,
      },
      select: exportSelect,
    });
    await enqueueExportJob(job.id);
    res.status(201).json({ data: { exportJob: shapeExportJob(job) } });
  },
);

exportsRouter.get(
  "/:organizationId/exports",
  requireAuth,
  requireOrganization,
  async (_req, res) => {
    const auth = res.locals.auth as AuthContext;
    const jobs = await prisma.exportJob.findMany({
      where: {
        organizationId: auth.organizationId!,
        ...(canViewAllExports(auth) ? {} : { requestedById: auth.userId }),
      },
      orderBy: { createdAt: "desc" },
      take: 100,
      select: exportSelect,
    });
    res.status(200).json({
      data: { exports: jobs.map(shapeExportJob) },
    });
  },
);

exportsRouter.get(
  "/:organizationId/exports/:exportId",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const job = await findVisibleExport(
      auth.organizationId!,
      param(req, "exportId"),
      auth,
    );
    if (!job) return sendExportNotFound(res);
    res.status(200).json({ data: { exportJob: shapeExportJob(job) } });
  },
);

exportsRouter.get(
  "/:organizationId/exports/:exportId/download",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const job = await findVisibleExport(
      auth.organizationId!,
      param(req, "exportId"),
      auth,
    );
    if (!job) return sendExportNotFound(res);
    if (job.status !== ExportJobStatus.COMPLETED || !job.objectKey) {
      res.status(409).json({
        error: {
          code: "EXPORT_NOT_READY",
          message: "This export is not ready for download yet.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    if (job.expiresAt && job.expiresAt <= new Date()) {
      res.status(410).json({
        error: {
          code: "EXPORT_EXPIRED",
          message: "This export has expired.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    let stream;
    try {
      stream = await getAttachmentStorage().get(job.objectKey);
    } catch {
      res.status(404).json({
        error: {
          code: "EXPORT_DATA_NOT_FOUND",
          message: "The export file data was not found.",
          requestId: res.locals.requestId,
        },
      });
      return;
    }
    const safeFileName = (job.fileName ?? "export").replace(/"/g, "");
    res
      .status(200)
      .setHeader("Content-Type", job.contentType ?? "application/octet-stream")
      .setHeader(
        "Content-Disposition",
        `attachment; filename="${safeFileName}"`,
      )
      .setHeader("X-Content-Type-Options", "nosniff");
    if (job.sizeBytes !== null) res.setHeader("Content-Length", job.sizeBytes);
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  },
);

exportsRouter.delete(
  "/:organizationId/exports/:exportId",
  requireAuth,
  requireOrganization,
  async (req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = auth.organizationId!;
    const exportId = param(req, "exportId");
    const job = await findVisibleExport(organizationId, exportId, auth);
    if (!job) return sendExportNotFound(res);
    if (job.objectKey) {
      await getAttachmentStorage()
        .delete(job.objectKey)
        .catch(() => undefined);
    }
    await prisma.exportJob.delete({
      where: { id: exportId, organizationId },
    });
    res.status(200).json({ data: { deleted: true, id: exportId } });
  },
);
