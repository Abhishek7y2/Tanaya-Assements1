import { OrganizationRole, Prisma, TaskStatus } from "@prisma/client";
import { Router } from "express";
import { prisma } from "../db/prisma.js";
import {
  requireAuth,
  requireOrganization,
  type AuthContext,
} from "../auth/auth-middleware.js";

export const dashboardRouter = Router();

dashboardRouter.get(
  "/:organizationId/dashboard",
  requireAuth,
  requireOrganization,
  async (_req, res) => {
    const auth = res.locals.auth as AuthContext;
    const organizationId = auth.organizationId!;
    const canViewAllProjects =
      auth.organizationRole === OrganizationRole.OWNER ||
      auth.organizationRole === OrganizationRole.PROJECT_MANAGER ||
      auth.organizationRole === OrganizationRole.AUDITOR;
    const projectWhere: Prisma.ProjectWhereInput = {
      organizationId,
      ...(canViewAllProjects
        ? {}
        : { memberships: { some: { userId: auth.userId } } }),
    };

    const [organization, projectScopes, teamMembers] = await Promise.all([
      prisma.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { id: true, name: true },
      }),
      prisma.project.findMany({
        where: projectWhere,
        select: { id: true, status: true },
      }),
      prisma.membership.count({
        where: { organizationId, status: "ACTIVE" },
      }),
    ]);

    const projectIds = projectScopes.map((project) => project.id);
    const now = new Date();
    const weekStart = new Date(now);
    weekStart.setUTCHours(0, 0, 0, 0);
    const day = weekStart.getUTCDay();
    weekStart.setUTCDate(weekStart.getUTCDate() - (day === 0 ? 6 : day - 1));

    const [
      taskGroups,
      overdueTasks,
      completedThisWeek,
      recentProjects,
      recentTasks,
      recentEvents,
    ] = await Promise.all([
      prisma.task.groupBy({
        by: ["projectId", "status"],
        where: { organizationId, projectId: { in: projectIds } },
        _count: { _all: true },
      }),
      prisma.task.count({
        where: {
          organizationId,
          projectId: { in: projectIds },
          status: { not: TaskStatus.DONE },
          dueDate: { lt: now },
        },
      }),
      prisma.task.count({
        where: {
          organizationId,
          projectId: { in: projectIds },
          status: TaskStatus.DONE,
          completedAt: { gte: weekStart },
        },
      }),
      prisma.project.findMany({
        where: projectWhere,
        orderBy: { updatedAt: "desc" },
        take: 3,
        select: {
          id: true,
          name: true,
          status: true,
          dueDate: true,
          createdBy: { select: { name: true } },
        },
      }),
      projectIds.length
        ? prisma.task.findMany({
            where: { organizationId, projectId: { in: projectIds } },
            orderBy: { updatedAt: "desc" },
            take: 6,
            select: {
              id: true,
              title: true,
              status: true,
              priority: true,
              startDate: true,
              dueDate: true,
              version: true,
              updatedAt: true,
              project: { select: { id: true, name: true } },
              assignee: {
                select: { user: { select: { id: true, name: true } } },
              },
            },
          })
        : Promise.resolve([]),
      projectIds.length
        ? prisma.activityEvent.findMany({
            where: { organizationId, projectId: { in: projectIds } },
            orderBy: { createdAt: "desc" },
            take: 5,
            select: {
              id: true,
              action: true,
              createdAt: true,
              actor: { select: { name: true } },
              project: { select: { name: true } },
              task: { select: { title: true } },
            },
          })
        : Promise.resolve([]),
    ]);

    const countsByProject = new Map<
      string,
      { total: number; completed: number }
    >();
    const taskCounts: Record<string, number> = {};
    for (const group of taskGroups) {
      const count = group._count._all;
      const projectCount = countsByProject.get(group.projectId) ?? {
        total: 0,
        completed: 0,
      };
      projectCount.total += count;
      if (group.status === TaskStatus.DONE) projectCount.completed += count;
      countsByProject.set(group.projectId, projectCount);
      taskCounts[group.status] = (taskCounts[group.status] ?? 0) + count;
    }

    const recentProjectData = recentProjects.map((project) => {
      const counts = countsByProject.get(project.id) ?? {
        total: 0,
        completed: 0,
      };
      return {
        id: project.id,
        name: project.name,
        status: project.status,
        ownerName: project.createdBy.name,
        dueDate: project.dueDate,
        totalTasks: counts.total,
        completedTasks: counts.completed,
        progress: counts.total
          ? Math.round((counts.completed / counts.total) * 100)
          : 0,
      };
    });

    const totalTasks = Object.values(taskCounts).reduce(
      (total, count) => total + count,
      0,
    );
    const completedTasks = taskCounts[TaskStatus.DONE] ?? 0;

    res.status(200).json({
      data: {
        organization,
        summary: {
          totalProjects: projectScopes.length,
          activeProjects: projectScopes.filter(
            (project) => project.status === "ACTIVE",
          ).length,
          completedTasks,
          completedThisWeek,
          teamMembers,
          overdueTasks,
          totalTasks,
        },
        taskDistribution: Object.values(TaskStatus).map((status) => ({
          status,
          count: taskCounts[status] ?? 0,
        })),
        projectProgress: recentProjectData,
        recentProjects: recentProjectData,
        recentTasks: recentTasks.map((task) => ({
          ...task,
          assignee: task.assignee?.user ?? null,
        })),
        recentActivity: recentEvents.map((event) => ({
          id: event.id,
          action: event.action,
          actorName: event.actor?.name ?? "System",
          projectName: event.project?.name ?? "Workspace",
          taskTitle: event.task?.title ?? null,
          createdAt: event.createdAt,
        })),
      },
    });
  },
);
