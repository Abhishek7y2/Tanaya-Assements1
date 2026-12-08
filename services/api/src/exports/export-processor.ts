import {
  ExportFormat,
  ExportJobStatus,
  ExportJobType,
  OrganizationRole,
  Prisma,
} from "@prisma/client";
import { prisma } from "../db/prisma.js";
import { getAttachmentStorage } from "../storage/attachment-storage.js";
import {
  parseExportFilters,
  serializeExport,
  type ExportFilters,
} from "./export-service.js";

export type ExportProcessingResult =
  "completed" | "already-completed" | "not-found";

const taskColumns = [
  "id",
  "title",
  "description",
  "status",
  "priority",
  "projectId",
  "projectName",
  "assigneeId",
  "assigneeName",
  "startDate",
  "dueDate",
  "completedAt",
  "createdAt",
  "updatedAt",
  "subtasks",
  "comments",
];

const activityColumns = [
  "id",
  "createdAt",
  "action",
  "actorName",
  "projectId",
  "projectName",
  "taskId",
  "taskTitle",
  "details",
];

function dateRange(filters: ExportFilters) {
  const range: { gte?: Date; lt?: Date } = {};
  if (filters.dateFrom)
    range.gte = new Date(`${filters.dateFrom}T00:00:00.000Z`);
  if (filters.dateTo) {
    const to = new Date(`${filters.dateTo}T00:00:00.000Z`);
    to.setUTCDate(to.getUTCDate() + 1);
    range.lt = to;
  }
  return Object.keys(range).length ? range : undefined;
}

async function buildExportRecords(
  organizationId: string,
  requestedById: string,
  type: ExportJobType,
  filters: ExportFilters,
): Promise<{ records: Record<string, unknown>[]; columns: string[] }> {
  const membership = await prisma.membership.findFirst({
    where: { organizationId, userId: requestedById },
    select: { role: true },
  });
  const canViewAll =
    membership?.role === OrganizationRole.OWNER ||
    membership?.role === OrganizationRole.PROJECT_MANAGER ||
    membership?.role === OrganizationRole.AUDITOR;
  const projectWhere: Prisma.ProjectWhereInput = {
    organizationId,
    ...(canViewAll ? {} : { memberships: { some: { userId: requestedById } } }),
    ...(filters.projectId ? { id: filters.projectId } : {}),
  };
  const range = dateRange(filters);

  if (type === ExportJobType.TASKS) {
    const tasks = await prisma.task.findMany({
      where: {
        organizationId,
        parentId: null,
        project: projectWhere,
        ...(filters.status ? { status: filters.status } : {}),
        ...(filters.assigneeId ? { assigneeId: filters.assigneeId } : {}),
        ...(range ? { dueDate: range } : {}),
      },
      orderBy: { createdAt: "asc" },
      take: 10000,
      select: {
        id: true,
        title: true,
        description: true,
        status: true,
        priority: true,
        projectId: true,
        assigneeId: true,
        startDate: true,
        dueDate: true,
        completedAt: true,
        createdAt: true,
        updatedAt: true,
        project: { select: { name: true } },
        assignee: {
          select: { user: { select: { name: true } } },
        },
        _count: { select: { children: true, comments: true } },
      },
    });
    return {
      columns: taskColumns,
      records: tasks.map((task) => ({
        id: task.id,
        title: task.title,
        description: task.description ?? "",
        status: task.status,
        priority: task.priority,
        projectId: task.projectId,
        projectName: task.project.name,
        assigneeId: task.assigneeId ?? "",
        assigneeName: task.assignee?.user.name ?? "",
        startDate: task.startDate?.toISOString() ?? "",
        dueDate: task.dueDate?.toISOString() ?? "",
        completedAt: task.completedAt?.toISOString() ?? "",
        createdAt: task.createdAt.toISOString(),
        updatedAt: task.updatedAt.toISOString(),
        subtasks: task._count.children,
        comments: task._count.comments,
      })),
    };
  }

  const events = await prisma.activityEvent.findMany({
    where: {
      organizationId,
      project: projectWhere,
      ...(range ? { createdAt: range } : {}),
    },
    orderBy: { createdAt: "asc" },
    take: 10000,
    select: {
      id: true,
      createdAt: true,
      action: true,
      details: true,
      projectId: true,
      taskId: true,
      actor: { select: { name: true } },
      project: { select: { name: true } },
      task: { select: { title: true } },
    },
  });
  return {
    columns: activityColumns,
    records: events.map((event) => ({
      id: event.id,
      createdAt: event.createdAt.toISOString(),
      action: event.action,
      actorName: event.actor?.name ?? "",
      projectId: event.projectId ?? "",
      projectName: event.project?.name ?? "",
      taskId: event.taskId ?? "",
      taskTitle: event.task?.title ?? "",
      details:
        event.details === null || event.details === undefined
          ? ""
          : JSON.stringify(event.details),
    })),
  };
}

export async function processExportJob(
  jobId: string,
): Promise<ExportProcessingResult> {
  const job = await prisma.exportJob.findUnique({ where: { id: jobId } });
  if (!job) return "not-found";
  if (job.status === ExportJobStatus.COMPLETED) return "already-completed";

  await prisma.exportJob.update({
    where: { id: jobId },
    data: { status: ExportJobStatus.PROCESSING, error: null },
  });

  try {
    const filters = parseExportFilters(job.filters) ?? {};
    const { records, columns } = await buildExportRecords(
      job.organizationId,
      job.requestedById,
      job.type,
      filters,
    );
    const content = serializeExport(
      records,
      columns,
      job.format,
      job.type,
      filters,
    );
    const extension = job.format === ExportFormat.CSV ? "csv" : "json";
    const contentType =
      job.format === ExportFormat.CSV
        ? "text/csv; charset=utf-8"
        : "application/json; charset=utf-8";
    const fileName = `${job.type.toLowerCase()}-export-${job.createdAt.toISOString().slice(0, 10)}.${extension}`;
    const objectKey = `exports/${job.organizationId}/${job.id}/${fileName}`;
    const buffer = Buffer.from(content, "utf8");
    await getAttachmentStorage().put(objectKey, buffer, contentType);
    await prisma.exportJob.update({
      where: { id: jobId },
      data: {
        status: ExportJobStatus.COMPLETED,
        fileName,
        objectKey,
        contentType,
        sizeBytes: buffer.length,
        completedAt: new Date(),
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        error: null,
      },
    });
    return "completed";
  } catch (cause) {
    const message =
      cause instanceof Error ? cause.message : "Export generation failed.";
    await prisma.exportJob.update({
      where: { id: jobId },
      data: {
        status: ExportJobStatus.FAILED,
        error: message.slice(0, 1000),
      },
    });
    throw cause;
  }
}
