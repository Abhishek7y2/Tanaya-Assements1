import "dotenv/config";
import { createHash } from "node:crypto";
import {
  ActivityAction,
  ExportFormat,
  ExportJobStatus,
  ExportJobType,
  InvitationStatus,
  MembershipStatus,
  MilestoneStatus,
  NotificationType,
  OrganizationRole,
  PrismaClient,
  ProjectAccessRole,
  ProjectStatus,
  TaskPriority,
  TaskStatus,
  WebhookDeliveryStatus,
  WorkflowEvent,
  WorkflowExecutionStatus,
} from "@prisma/client";
import { hashPassword } from "./security/password.js";
import { encryptWebhookSecret } from "./webhooks/webhook-service.js";

const prisma = new PrismaClient();

async function seed() {
  const password = process.env.SEED_USER_PASSWORD;
  if (!password || password.length < 16) {
    throw new Error(
      "Set a local SEED_USER_PASSWORD with at least 16 characters before seeding.",
    );
  }

  const organization = await prisma.organization.upsert({
    where: { slug: "tanaya-demo" },
    update: { name: "Tanaya Demo Workspace" },
    create: {
      id: "seed-org-tanaya",
      name: "Tanaya Demo Workspace",
      slug: "tanaya-demo",
    },
  });

  const owner = await prisma.user.upsert({
    where: { email: "owner@tanaya.example" },
    update: {
      name: "Tanaya Demo Owner",
    },
    create: {
      id: "seed-user-owner",
      email: "owner@tanaya.example",
      name: "Tanaya Demo Owner",
      passwordHash: await hashPassword(password),
    },
  });
  const member = await prisma.user.upsert({
    where: { email: "member@tanaya.example" },
    update: {
      name: "Tanaya Demo Member",
    },
    create: {
      id: "seed-user-member",
      email: "member@tanaya.example",
      name: "Tanaya Demo Member",
      passwordHash: await hashPassword(password),
    },
  });

  await prisma.membership.upsert({
    where: {
      userId_organizationId: {
        userId: owner.id,
        organizationId: organization.id,
      },
    },
    update: { role: OrganizationRole.OWNER, status: MembershipStatus.ACTIVE },
    create: {
      id: "seed-membership-owner",
      organizationId: organization.id,
      userId: owner.id,
      role: OrganizationRole.OWNER,
    },
  });
  await prisma.membership.upsert({
    where: {
      userId_organizationId: {
        userId: member.id,
        organizationId: organization.id,
      },
    },
    update: {
      role: OrganizationRole.TEAM_MEMBER,
      status: MembershipStatus.ACTIVE,
    },
    create: {
      id: "seed-membership-member",
      organizationId: organization.id,
      userId: member.id,
      role: OrganizationRole.TEAM_MEMBER,
    },
  });

  const manager = await prisma.user.upsert({
    where: { email: "pm@tanaya.example" },
    update: {
      name: "Tanaya Demo Project Manager",
    },
    create: {
      id: "seed-user-manager",
      email: "pm@tanaya.example",
      name: "Tanaya Demo Project Manager",
      passwordHash: await hashPassword(password),
    },
  });
  await prisma.membership.upsert({
    where: {
      userId_organizationId: {
        userId: manager.id,
        organizationId: organization.id,
      },
    },
    update: {
      role: OrganizationRole.PROJECT_MANAGER,
      status: MembershipStatus.ACTIVE,
    },
    create: {
      id: "seed-membership-manager",
      organizationId: organization.id,
      userId: manager.id,
      role: OrganizationRole.PROJECT_MANAGER,
    },
  });

  const auditor = await prisma.user.upsert({
    where: { email: "auditor@tanaya.example" },
    update: {
      name: "Tanaya Demo Auditor",
    },
    create: {
      id: "seed-user-auditor",
      email: "auditor@tanaya.example",
      name: "Tanaya Demo Auditor",
      passwordHash: await hashPassword(password),
    },
  });
  await prisma.membership.upsert({
    where: {
      userId_organizationId: {
        userId: auditor.id,
        organizationId: organization.id,
      },
    },
    update: {
      role: OrganizationRole.AUDITOR,
      status: MembershipStatus.ACTIVE,
    },
    create: {
      id: "seed-membership-auditor",
      organizationId: organization.id,
      userId: auditor.id,
      role: OrganizationRole.AUDITOR,
    },
  });

  const team = await prisma.team.upsert({
    where: {
      organizationId_name: {
        organizationId: organization.id,
        name: "Product Team",
      },
    },
    update: { description: "Synthetic demo team" },
    create: {
      id: "seed-team-product",
      organizationId: organization.id,
      name: "Product Team",
      description: "Synthetic demo team",
    },
  });
  await prisma.teamMembership.upsert({
    where: { teamId_userId: { teamId: team.id, userId: owner.id } },
    update: {},
    create: {
      id: "seed-team-owner",
      organizationId: organization.id,
      teamId: team.id,
      userId: owner.id,
    },
  });
  await prisma.teamMembership.upsert({
    where: { teamId_userId: { teamId: team.id, userId: member.id } },
    update: {},
    create: {
      id: "seed-team-member",
      organizationId: organization.id,
      teamId: team.id,
      userId: member.id,
    },
  });

  const project = await prisma.project.upsert({
    where: { id: "seed-project-launch" },
    update: { name: "Product Launch", status: ProjectStatus.ACTIVE },
    create: {
      id: "seed-project-launch",
      organizationId: organization.id,
      name: "Product Launch",
      description:
        "Synthetic project for local development and assessment demos.",
      status: ProjectStatus.ACTIVE,
      createdById: owner.id,
    },
  });

  await prisma.projectMembership.upsert({
    where: { projectId_userId: { projectId: project.id, userId: owner.id } },
    update: { accessRole: ProjectAccessRole.MANAGER },
    create: {
      id: "seed-project-owner",
      organizationId: organization.id,
      projectId: project.id,
      userId: owner.id,
      accessRole: ProjectAccessRole.MANAGER,
    },
  });
  await prisma.projectMembership.upsert({
    where: { projectId_userId: { projectId: project.id, userId: member.id } },
    update: { accessRole: ProjectAccessRole.CONTRIBUTOR },
    create: {
      id: "seed-project-member",
      organizationId: organization.id,
      projectId: project.id,
      userId: member.id,
      accessRole: ProjectAccessRole.CONTRIBUTOR,
    },
  });

  const milestone = await prisma.milestone.upsert({
    where: { id: "seed-milestone-planning" },
    update: { name: "Planning and discovery" },
    create: {
      id: "seed-milestone-planning",
      organizationId: organization.id,
      projectId: project.id,
      name: "Planning and discovery",
      position: 0,
    },
  });

  const task = await prisma.task.upsert({
    where: { id: "seed-task-research" },
    update: {
      title: "Prepare customer interviews",
      status: TaskStatus.IN_PROGRESS,
    },
    create: {
      id: "seed-task-research",
      organizationId: organization.id,
      projectId: project.id,
      milestoneId: milestone.id,
      assigneeId: member.id,
      createdById: owner.id,
      title: "Prepare customer interviews",
      description: "Sample task; use synthetic data only.",
      status: TaskStatus.IN_PROGRESS,
      priority: TaskPriority.NORMAL,
    },
  });

  await prisma.activityEvent.upsert({
    where: { id: "seed-event-task-created" },
    update: { action: ActivityAction.TASK_CREATED },
    create: {
      id: "seed-event-task-created",
      organizationId: organization.id,
      actorId: owner.id,
      projectId: project.id,
      taskId: task.id,
      action: ActivityAction.TASK_CREATED,
      details: { source: "seed", synthetic: true },
    },
  });

  const dayMs = 24 * 60 * 60 * 1000;
  const now = new Date();
  const offsetDate = (days: number) => new Date(now.getTime() + days * dayMs);

  // Additional Teams
  const engTeam = await prisma.team.upsert({
    where: {
      organizationId_name: {
        organizationId: organization.id,
        name: "Core Engineering",
      },
    },
    update: { description: "Backend APIs, workers, and platform reliability" },
    create: {
      id: "seed-team-eng",
      organizationId: organization.id,
      name: "Core Engineering",
      description: "Backend APIs, workers, and platform reliability",
      leadUserId: manager.id,
    },
  });
  await prisma.teamMembership.upsert({
    where: { teamId_userId: { teamId: engTeam.id, userId: manager.id } },
    update: {},
    create: {
      id: "seed-team-eng-pm",
      organizationId: organization.id,
      teamId: engTeam.id,
      userId: manager.id,
    },
  });
  await prisma.teamMembership.upsert({
    where: { teamId_userId: { teamId: engTeam.id, userId: member.id } },
    update: {},
    create: {
      id: "seed-team-eng-member",
      organizationId: organization.id,
      teamId: engTeam.id,
      userId: member.id,
    },
  });

  const opsTeam = await prisma.team.upsert({
    where: {
      organizationId_name: {
        organizationId: organization.id,
        name: "Compliance & Ops",
      },
    },
    update: { description: "Security reviews, audit logs, and release readiness" },
    create: {
      id: "seed-team-ops",
      organizationId: organization.id,
      name: "Compliance & Ops",
      description: "Security reviews, audit logs, and release readiness",
      leadUserId: owner.id,
    },
  });
  await prisma.teamMembership.upsert({
    where: { teamId_userId: { teamId: opsTeam.id, userId: owner.id } },
    update: {},
    create: {
      id: "seed-team-ops-owner",
      organizationId: organization.id,
      teamId: opsTeam.id,
      userId: owner.id,
    },
  });
  await prisma.teamMembership.upsert({
    where: { teamId_userId: { teamId: opsTeam.id, userId: auditor.id } },
    update: {},
    create: {
      id: "seed-team-ops-auditor",
      organizationId: organization.id,
      teamId: opsTeam.id,
      userId: auditor.id,
    },
  });

  // Ensure manager & auditor have project access on Product Launch too
  await prisma.projectMembership.upsert({
    where: { projectId_userId: { projectId: project.id, userId: manager.id } },
    update: { accessRole: ProjectAccessRole.MANAGER },
    create: {
      id: "seed-project-launch-pm",
      organizationId: organization.id,
      projectId: project.id,
      userId: manager.id,
      accessRole: ProjectAccessRole.MANAGER,
    },
  });
  await prisma.projectMembership.upsert({
    where: { projectId_userId: { projectId: project.id, userId: auditor.id } },
    update: { accessRole: ProjectAccessRole.VIEWER },
    create: {
      id: "seed-project-launch-auditor",
      organizationId: organization.id,
      projectId: project.id,
      userId: auditor.id,
      accessRole: ProjectAccessRole.VIEWER,
    },
  });

  // Additional Projects
  const portalProject = await prisma.project.upsert({
    where: { id: "seed-project-portal" },
    update: {
      name: "Customer Portal Redesign",
      status: ProjectStatus.ACTIVE,
      dueDate: offsetDate(21),
    },
    create: {
      id: "seed-project-portal",
      organizationId: organization.id,
      name: "Customer Portal Redesign",
      description: "Modern enterprise UI, role portals, and live analytics views.",
      status: ProjectStatus.ACTIVE,
      startDate: offsetDate(-10),
      dueDate: offsetDate(21),
      createdById: manager.id,
    },
  });

  const gatewayProject = await prisma.project.upsert({
    where: { id: "seed-project-gateway" },
    update: {
      name: "API Gateway v2",
      status: ProjectStatus.PLANNING,
      dueDate: offsetDate(35),
    },
    create: {
      id: "seed-project-gateway",
      organizationId: organization.id,
      name: "API Gateway v2",
      description: "Rate limiting, webhook signing, and multi-instance SSE routing.",
      status: ProjectStatus.PLANNING,
      startDate: offsetDate(2),
      dueDate: offsetDate(35),
      createdById: owner.id,
    },
  });

  const securityProject = await prisma.project.upsert({
    where: { id: "seed-project-security" },
    update: {
      name: "SOC2 & Audit Readiness",
      status: ProjectStatus.COMPLETED,
      dueDate: offsetDate(-2),
    },
    create: {
      id: "seed-project-security",
      organizationId: organization.id,
      name: "SOC2 & Audit Readiness",
      description: "Tenant isolation constraints, audit trail, and backup drills.",
      status: ProjectStatus.COMPLETED,
      startDate: offsetDate(-30),
      dueDate: offsetDate(-2),
      createdById: owner.id,
    },
  });

  // Project memberships for all additional projects
  for (const proj of [portalProject, gatewayProject, securityProject]) {
    await prisma.projectMembership.upsert({
      where: { projectId_userId: { projectId: proj.id, userId: owner.id } },
      update: { accessRole: ProjectAccessRole.MANAGER },
      create: {
        id: `seed-pm-${proj.id}-owner`,
        organizationId: organization.id,
        projectId: proj.id,
        userId: owner.id,
        accessRole: ProjectAccessRole.MANAGER,
      },
    });
    await prisma.projectMembership.upsert({
      where: { projectId_userId: { projectId: proj.id, userId: manager.id } },
      update: { accessRole: ProjectAccessRole.MANAGER },
      create: {
        id: `seed-pm-${proj.id}-pm`,
        organizationId: organization.id,
        projectId: proj.id,
        userId: manager.id,
        accessRole: ProjectAccessRole.MANAGER,
      },
    });
    await prisma.projectMembership.upsert({
      where: { projectId_userId: { projectId: proj.id, userId: member.id } },
      update: { accessRole: ProjectAccessRole.CONTRIBUTOR },
      create: {
        id: `seed-pm-${proj.id}-member`,
        organizationId: organization.id,
        projectId: proj.id,
        userId: member.id,
        accessRole: ProjectAccessRole.CONTRIBUTOR,
      },
    });
    await prisma.projectMembership.upsert({
      where: { projectId_userId: { projectId: proj.id, userId: auditor.id } },
      update: { accessRole: ProjectAccessRole.VIEWER },
      create: {
        id: `seed-pm-${proj.id}-auditor`,
        organizationId: organization.id,
        projectId: proj.id,
        userId: auditor.id,
        accessRole: ProjectAccessRole.VIEWER,
      },
    });
  }

  // Milestones
  const milestoneBeta = await prisma.milestone.upsert({
    where: { id: "seed-milestone-beta" },
    update: { name: "Beta Launch Readiness", status: MilestoneStatus.IN_PROGRESS },
    create: {
      id: "seed-milestone-beta",
      organizationId: organization.id,
      projectId: project.id,
      name: "Beta Launch Readiness",
      description: "Complete onboarding flow and customer pilot verification.",
      status: MilestoneStatus.IN_PROGRESS,
      ownerId: manager.id,
      dueDate: offsetDate(10),
      position: 1,
    },
  });

  const milestoneDesign = await prisma.milestone.upsert({
    where: { id: "seed-milestone-design" },
    update: { name: "Enterprise UI Sign-off", status: MilestoneStatus.COMPLETED },
    create: {
      id: "seed-milestone-design",
      organizationId: organization.id,
      projectId: portalProject.id,
      name: "Enterprise UI Sign-off",
      description: "Design system tokens, role portals, and responsive layouts.",
      status: MilestoneStatus.COMPLETED,
      ownerId: owner.id,
      dueDate: offsetDate(-1),
      position: 0,
    },
  });

  const milestoneGateway = await prisma.milestone.upsert({
    where: { id: "seed-milestone-gateway" },
    update: { name: "Webhook & SSE Hardening", status: MilestoneStatus.NOT_STARTED },
    create: {
      id: "seed-milestone-gateway",
      organizationId: organization.id,
      projectId: gatewayProject.id,
      name: "Webhook & SSE Hardening",
      description: "HMAC signature validation and Redis Pub/Sub failover.",
      status: MilestoneStatus.NOT_STARTED,
      ownerId: manager.id,
      dueDate: offsetDate(20),
      position: 0,
    },
  });

  const milestoneSecurity = await prisma.milestone.upsert({
    where: { id: "seed-milestone-security" },
    update: { name: "Audit & Backup Sign-off", status: MilestoneStatus.COMPLETED },
    create: {
      id: "seed-milestone-security",
      organizationId: organization.id,
      projectId: securityProject.id,
      name: "Audit & Backup Sign-off",
      description: "PostgreSQL backup restore drill and RBAC verification.",
      status: MilestoneStatus.COMPLETED,
      ownerId: owner.id,
      dueDate: offsetDate(-3),
      position: 0,
    },
  });

  // Rich Task Set across all statuses, priorities, assignees, and dates
  const demoTasks = [
    {
      id: "seed-task-launch-deck",
      projectId: project.id,
      milestoneId: milestone.id,
      assigneeId: owner.id,
      title: "Finalize GTM launch checklist",
      description: "Coordinate product, support, and release notes.",
      status: TaskStatus.DONE,
      priority: TaskPriority.HIGH,
      startDate: offsetDate(-7),
      dueDate: offsetDate(-1),
      completedAt: offsetDate(-1),
    },
    {
      id: "seed-task-pilot-onboarding",
      projectId: project.id,
      milestoneId: milestoneBeta.id,
      assigneeId: manager.id,
      title: "Configure pilot workspace templates",
      description: "Set up default project boards for pilot customers.",
      status: TaskStatus.IN_REVIEW,
      priority: TaskPriority.HIGH,
      startDate: offsetDate(-3),
      dueDate: offsetDate(2),
      completedAt: null,
    },
    {
      id: "seed-task-pricing-qa",
      projectId: project.id,
      milestoneId: milestoneBeta.id,
      assigneeId: member.id,
      title: "Verify invitation email templates",
      description: "Check Mailpit rendering across desktop and mobile.",
      status: TaskStatus.TODO,
      priority: TaskPriority.NORMAL,
      startDate: offsetDate(0),
      dueDate: offsetDate(5),
      completedAt: null,
    },
    {
      id: "seed-task-overdue-legal",
      projectId: project.id,
      milestoneId: milestoneBeta.id,
      assigneeId: member.id,
      title: "Update terms of service link in footer",
      description: "Pending legal review before public launch.",
      status: TaskStatus.BLOCKED,
      priority: TaskPriority.URGENT,
      startDate: offsetDate(-6),
      dueDate: offsetDate(-2),
      completedAt: null,
    },
    {
      id: "seed-task-portal-nav",
      projectId: portalProject.id,
      milestoneId: milestoneDesign.id,
      assigneeId: member.id,
      title: "Build Midnight Navy enterprise sidebar",
      description: "Apply module color pills and responsive navigation.",
      status: TaskStatus.DONE,
      priority: TaskPriority.HIGH,
      startDate: offsetDate(-8),
      dueDate: offsetDate(-2),
      completedAt: offsetDate(-2),
    },
    {
      id: "seed-task-portal-charts",
      projectId: portalProject.id,
      milestoneId: milestoneDesign.id,
      assigneeId: manager.id,
      title: "Implement KPI sparklines & donut chart",
      description: "Visualize completion, in-progress, todo, and overdue metrics.",
      status: TaskStatus.DONE,
      priority: TaskPriority.NORMAL,
      startDate: offsetDate(-5),
      dueDate: offsetDate(0),
      completedAt: offsetDate(0),
    },
    {
      id: "seed-task-portal-profile",
      projectId: portalProject.id,
      milestoneId: milestoneDesign.id,
      assigneeId: member.id,
      title: "Add slide-over user profile drawer",
      description: "Support profile details tab, edit name, and logout.",
      status: TaskStatus.IN_PROGRESS,
      priority: TaskPriority.HIGH,
      startDate: offsetDate(-2),
      dueDate: offsetDate(1),
      completedAt: null,
    },
    {
      id: "seed-task-portal-a11y",
      projectId: portalProject.id,
      milestoneId: milestoneDesign.id,
      assigneeId: owner.id,
      title: "Run Playwright accessibility & guard suite",
      description: "Verify route guards and keyboard focus management.",
      status: TaskStatus.IN_REVIEW,
      priority: TaskPriority.NORMAL,
      startDate: offsetDate(-1),
      dueDate: offsetDate(4),
      completedAt: null,
    },
    {
      id: "seed-task-gw-hmac",
      projectId: gatewayProject.id,
      milestoneId: milestoneGateway.id,
      assigneeId: manager.id,
      title: "Benchmark HMAC-SHA256 webhook worker",
      description: "Measure retry backoff under simulated receiver timeouts.",
      status: TaskStatus.IN_PROGRESS,
      priority: TaskPriority.URGENT,
      startDate: offsetDate(-2),
      dueDate: offsetDate(3),
      completedAt: null,
    },
    {
      id: "seed-task-gw-sse",
      projectId: gatewayProject.id,
      milestoneId: milestoneGateway.id,
      assigneeId: member.id,
      title: "Test Redis GETDEL single-use SSE tickets",
      description: "Ensure replay protection across two API instances.",
      status: TaskStatus.TODO,
      priority: TaskPriority.HIGH,
      startDate: offsetDate(1),
      dueDate: offsetDate(7),
      completedAt: null,
    },
    {
      id: "seed-task-gw-streaming",
      projectId: gatewayProject.id,
      milestoneId: milestoneGateway.id,
      assigneeId: owner.id,
      title: "Validate FastAPI NDJSON 1M record stream",
      description: "Confirm flat memory profile under streaming load.",
      status: TaskStatus.TODO,
      priority: TaskPriority.NORMAL,
      startDate: offsetDate(2),
      dueDate: offsetDate(9),
      completedAt: null,
    },
    {
      id: "seed-task-sec-rls",
      projectId: securityProject.id,
      milestoneId: milestoneSecurity.id,
      assigneeId: owner.id,
      title: "Verify cross-tenant 404 isolation",
      description: "Run automated negative tenant-boundary integration suite.",
      status: TaskStatus.DONE,
      priority: TaskPriority.URGENT,
      startDate: offsetDate(-14),
      dueDate: offsetDate(-4),
      completedAt: offsetDate(-4),
    },
    {
      id: "seed-task-sec-backup",
      projectId: securityProject.id,
      milestoneId: milestoneSecurity.id,
      assigneeId: manager.id,
      title: "Execute pg_dump backup & restore drill",
      description: "Validate clean restore onto fresh PostgreSQL volume.",
      status: TaskStatus.DONE,
      priority: TaskPriority.HIGH,
      startDate: offsetDate(-10),
      dueDate: offsetDate(-3),
      completedAt: offsetDate(-3),
    },
    {
      id: "seed-task-overdue-docs",
      projectId: gatewayProject.id,
      milestoneId: milestoneGateway.id,
      assigneeId: member.id,
      title: "Publish OpenAPI 3.1 webhook examples",
      description: "Add payload samples to Postman collection.",
      status: TaskStatus.TODO,
      priority: TaskPriority.LOW,
      startDate: offsetDate(-5),
      dueDate: offsetDate(-1),
      completedAt: null,
    },
  ];

  for (const t of demoTasks) {
    await prisma.task.upsert({
      where: { id: t.id },
      update: {
        title: t.title,
        status: t.status,
        priority: t.priority,
        dueDate: t.dueDate,
        completedAt: t.completedAt,
      },
      create: {
        id: t.id,
        organizationId: organization.id,
        projectId: t.projectId,
        milestoneId: t.milestoneId,
        assigneeId: t.assigneeId,
        createdById: owner.id,
        title: t.title,
        description: t.description,
        status: t.status,
        priority: t.priority,
        startDate: t.startDate,
        dueDate: t.dueDate,
        completedAt: t.completedAt,
      },
    });
  }

  // Comments
  await prisma.comment.upsert({
    where: { id: "seed-comment-1" },
    update: { body: "Pilot onboarding checklist is ready for review." },
    create: {
      id: "seed-comment-1",
      organizationId: organization.id,
      taskId: task.id,
      authorId: manager.id,
      body: "Pilot onboarding checklist is ready for review.",
    },
  });
  await prisma.comment.upsert({
    where: { id: "seed-comment-2" },
    update: { body: "Verified Mailpit delivery and SSE updates locally!" },
    create: {
      id: "seed-comment-2",
      organizationId: organization.id,
      taskId: "seed-task-portal-profile",
      authorId: member.id,
      body: "Verified Mailpit delivery and SSE updates locally!",
    },
  });

  // Activity Events
  const activitySeeds = [
    {
      id: "seed-act-portal-created",
      actorId: manager.id,
      projectId: portalProject.id,
      taskId: null,
      action: ActivityAction.PROJECT_CREATED,
    },
    {
      id: "seed-act-task-completed",
      actorId: owner.id,
      projectId: project.id,
      taskId: "seed-task-launch-deck",
      action: ActivityAction.TASK_COMPLETED,
    },
    {
      id: "seed-act-comment-added",
      actorId: member.id,
      projectId: portalProject.id,
      taskId: "seed-task-portal-profile",
      action: ActivityAction.COMMENT_ADDED,
    },
    {
      id: "seed-act-sec-completed",
      actorId: manager.id,
      projectId: securityProject.id,
      taskId: "seed-task-sec-backup",
      action: ActivityAction.TASK_COMPLETED,
    },
  ];
  for (const act of activitySeeds) {
    await prisma.activityEvent.upsert({
      where: { id: act.id },
      update: { action: act.action },
      create: {
        id: act.id,
        organizationId: organization.id,
        actorId: act.actorId,
        projectId: act.projectId,
        taskId: act.taskId,
        action: act.action,
        details: { source: "seed", synthetic: true },
      },
    });
  }

  // Audit Logs
  const auditSeeds = [
    {
      id: "seed-audit-org",
      actorId: owner.id,
      action: "ORGANIZATION_SEEDED",
      targetType: "Organization",
      targetId: organization.id,
    },
    {
      id: "seed-audit-pm-role",
      actorId: owner.id,
      action: "MEMBERSHIP_ROLE_ASSIGNED",
      targetType: "Membership",
      targetId: manager.id,
    },
    {
      id: "seed-audit-sec-project",
      actorId: owner.id,
      action: "PROJECT_COMPLETED",
      targetType: "Project",
      targetId: securityProject.id,
    },
  ];
  for (const aud of auditSeeds) {
    await prisma.auditLog.upsert({
      where: { id: aud.id },
      update: { action: aud.action },
      create: {
        id: aud.id,
        organizationId: organization.id,
        actorId: aud.actorId,
        action: aud.action,
        targetType: aud.targetType,
        targetId: aud.targetId,
        details: { synthetic: true },
      },
    });
  }

  // Notifications (unread + read for owner, pm, and member)
  const notificationSeeds = [
    {
      id: "seed-notif-owner-1",
      userId: owner.id,
      actorId: manager.id,
      projectId: portalProject.id,
      taskId: "seed-task-portal-a11y",
      type: NotificationType.TASK_ASSIGNED,
      title: "Assigned: Run Playwright accessibility & guard suite",
      body: "Tanaya Demo Project Manager assigned a task in Customer Portal Redesign.",
      idempotencyKey: "seed-notif-owner-1",
      readAt: null,
    },
    {
      id: "seed-notif-owner-2",
      userId: owner.id,
      actorId: member.id,
      projectId: project.id,
      taskId: "seed-task-overdue-legal",
      type: NotificationType.TASK_DUE_SOON,
      title: "Overdue task needs attention",
      body: "Update terms of service link in footer is currently blocked.",
      idempotencyKey: "seed-notif-owner-2",
      readAt: null,
    },
    {
      id: "seed-notif-pm-1",
      userId: manager.id,
      actorId: owner.id,
      projectId: gatewayProject.id,
      taskId: "seed-task-gw-hmac",
      type: NotificationType.TASK_ASSIGNED,
      title: "Assigned: Benchmark HMAC-SHA256 webhook worker",
      body: "Priority set to Urgent in API Gateway v2.",
      idempotencyKey: "seed-notif-pm-1",
      readAt: null,
    },
    {
      id: "seed-notif-member-1",
      userId: member.id,
      actorId: manager.id,
      projectId: portalProject.id,
      taskId: "seed-task-portal-profile",
      type: NotificationType.TASK_COMMENT_ADDED,
      title: "New activity on Add slide-over user profile drawer",
      body: "Customer Portal Redesign task is in progress.",
      idempotencyKey: "seed-notif-member-1",
      readAt: null,
    },
  ];
  for (const n of notificationSeeds) {
    await prisma.notification.upsert({
      where: {
        organizationId_idempotencyKey: {
          organizationId: organization.id,
          idempotencyKey: n.idempotencyKey,
        },
      },
      update: { title: n.title },
      create: {
        id: n.id,
        organizationId: organization.id,
        userId: n.userId,
        actorId: n.actorId,
        projectId: n.projectId,
        taskId: n.taskId,
        type: n.type,
        title: n.title,
        body: n.body,
        idempotencyKey: n.idempotencyKey,
        readAt: n.readAt,
      },
    });
  }

  // Workflow Rules & Executions
  const ruleUrgent = await prisma.workflowRule.upsert({
    where: { id: "seed-workflow-urgent" },
    update: { name: "Notify owner on urgent task creation", enabled: true },
    create: {
      id: "seed-workflow-urgent",
      organizationId: organization.id,
      createdById: owner.id,
      name: "Notify owner on urgent task creation",
      event: WorkflowEvent.TASK_CREATED,
      conditions: { priority: "URGENT" },
      actions: [{ type: "NOTIFY_OWNER", channel: "IN_APP" }],
      enabled: true,
    },
  });

  await prisma.workflowRule.upsert({
    where: { id: "seed-workflow-review" },
    update: { name: "Alert PM when task moves to In Review", enabled: true },
    create: {
      id: "seed-workflow-review",
      organizationId: organization.id,
      createdById: manager.id,
      name: "Alert PM when task moves to In Review",
      event: WorkflowEvent.TASK_STATUS_CHANGED,
      conditions: { toStatus: "IN_REVIEW" },
      actions: [{ type: "NOTIFY_ASSIGNEES", channel: "EMAIL" }],
      enabled: true,
    },
  });

  await prisma.workflowExecution.upsert({
    where: {
      organizationId_idempotencyKey: {
        organizationId: organization.id,
        idempotencyKey: "seed-wf-exec-1",
      },
    },
    update: { status: WorkflowExecutionStatus.SUCCEEDED },
    create: {
      id: "seed-wf-exec-1",
      organizationId: organization.id,
      ruleId: ruleUrgent.id,
      event: WorkflowEvent.TASK_CREATED,
      status: WorkflowExecutionStatus.SUCCEEDED,
      attempts: 1,
      idempotencyKey: "seed-wf-exec-1",
      sourceType: "Task",
      sourceId: "seed-task-gw-hmac",
      payload: { taskId: "seed-task-gw-hmac", priority: "URGENT" },
      result: { notified: true },
      startedAt: offsetDate(-2),
      finishedAt: offsetDate(-2),
    },
  });

  // Additional Team Members for rich Members, Teams & Workload views
  const extraUsers = [
    {
      id: "seed-user-riya",
      email: "riya.kapoor@tanaya.example",
      name: "Riya Kapoor",
      role: OrganizationRole.TEAM_MEMBER,
      teamId: team.id,
      projectId: portalProject.id,
      accessRole: ProjectAccessRole.CONTRIBUTOR,
    },
    {
      id: "seed-user-aman",
      email: "aman.patel@tanaya.example",
      name: "Aman Patel",
      role: OrganizationRole.TEAM_MEMBER,
      teamId: engTeam.id,
      projectId: gatewayProject.id,
      accessRole: ProjectAccessRole.CONTRIBUTOR,
    },
    {
      id: "seed-user-neha",
      email: "neha.sharma@tanaya.example",
      name: "Neha Sharma",
      role: OrganizationRole.PROJECT_MANAGER,
      teamId: engTeam.id,
      projectId: project.id,
      accessRole: ProjectAccessRole.MANAGER,
    },
  ];

  for (const u of extraUsers) {
    const createdUser = await prisma.user.upsert({
      where: { email: u.email },
      update: { name: u.name },
      create: {
        id: u.id,
        email: u.email,
        name: u.name,
        passwordHash: await hashPassword(password),
      },
    });
    await prisma.membership.upsert({
      where: {
        userId_organizationId: {
          userId: createdUser.id,
          organizationId: organization.id,
        },
      },
      update: { role: u.role, status: MembershipStatus.ACTIVE },
      create: {
        id: `seed-mem-${u.id}`,
        organizationId: organization.id,
        userId: createdUser.id,
        role: u.role,
        status: MembershipStatus.ACTIVE,
      },
    });
    await prisma.teamMembership.upsert({
      where: { teamId_userId: { teamId: u.teamId, userId: createdUser.id } },
      update: {},
      create: {
        id: `seed-tm-${u.id}`,
        organizationId: organization.id,
        teamId: u.teamId,
        userId: createdUser.id,
      },
    });
    await prisma.projectMembership.upsert({
      where: {
        projectId_userId: { projectId: u.projectId, userId: createdUser.id },
      },
      update: { accessRole: u.accessRole },
      create: {
        id: `seed-pm-${u.id}`,
        organizationId: organization.id,
        projectId: u.projectId,
        userId: createdUser.id,
        accessRole: u.accessRole,
      },
    });
  }

  // Pending Invitations
  const inviteSeeds = [
    {
      id: "seed-invite-1",
      email: "vikram.joshi@tanaya.example",
      role: OrganizationRole.TEAM_MEMBER,
    },
    {
      id: "seed-invite-2",
      email: "priya.nair@tanaya.example",
      role: OrganizationRole.AUDITOR,
    },
  ];
  for (const inv of inviteSeeds) {
    const tokenHash = createHash("sha256").update(inv.id).digest("hex");
    await prisma.invitation.upsert({
      where: { tokenHash },
      update: { status: InvitationStatus.PENDING, expiresAt: offsetDate(7) },
      create: {
        id: inv.id,
        organizationId: organization.id,
        email: inv.email,
        role: inv.role,
        tokenHash,
        status: InvitationStatus.PENDING,
        invitedById: owner.id,
        expiresAt: offsetDate(7),
      },
    });
  }

  // Export Jobs (Reports Tab)
  const exportSeeds = [
    {
      id: "seed-export-tasks-csv",
      type: ExportJobType.TASKS,
      format: ExportFormat.CSV,
      status: ExportJobStatus.COMPLETED,
      fileName: "worksphere-tasks-report.csv",
      contentType: "text/csv",
      sizeBytes: 4280,
      filters: { status: "ALL" },
      completedAt: offsetDate(-1),
    },
    {
      id: "seed-export-activity-json",
      type: ExportJobType.ACTIVITY,
      format: ExportFormat.JSON,
      status: ExportJobStatus.COMPLETED,
      fileName: "worksphere-activity-log.json",
      contentType: "application/json",
      sizeBytes: 8640,
      filters: { range: "30d" },
      completedAt: offsetDate(-2),
    },
    {
      id: "seed-export-tasks-json",
      type: ExportJobType.TASKS,
      format: ExportFormat.JSON,
      status: ExportJobStatus.COMPLETED,
      fileName: "worksphere-q4-tasks.json",
      contentType: "application/json",
      sizeBytes: 6120,
      filters: { priority: "HIGH" },
      completedAt: offsetDate(0),
    },
  ];
  for (const exp of exportSeeds) {
    await prisma.exportJob.upsert({
      where: { id: exp.id },
      update: { status: exp.status, fileName: exp.fileName },
      create: {
        id: exp.id,
        organizationId: organization.id,
        requestedById: owner.id,
        type: exp.type,
        format: exp.format,
        status: exp.status,
        filters: exp.filters,
        fileName: exp.fileName,
        contentType: exp.contentType,
        sizeBytes: exp.sizeBytes,
        expiresAt: offsetDate(30),
        completedAt: exp.completedAt,
      },
    });
  }

  // Webhook Endpoints & Deliveries (Integrations Tab)
  const webhookSecretEncrypted = encryptWebhookSecret(
    "whsec_demo_worksphere_local_only_key",
  );
  const slackWebhook = await prisma.webhookEndpoint.upsert({
    where: { id: "seed-webhook-slack" },
    update: { name: "Slack Release Alerts", enabled: true },
    create: {
      id: "seed-webhook-slack",
      organizationId: organization.id,
      createdById: owner.id,
      name: "Slack Release Alerts",
      url: "https://hooks.example.local/services/worksphere-releases",
      secretEncrypted: webhookSecretEncrypted,
      events: ["TASK_CREATED", "TASK_STATUS_CHANGED", "MILESTONE_COMPLETED"],
      enabled: true,
    },
  });

  const ciWebhook = await prisma.webhookEndpoint.upsert({
    where: { id: "seed-webhook-ci" },
    update: { name: "GitHub Deployment Sync", enabled: true },
    create: {
      id: "seed-webhook-ci",
      organizationId: organization.id,
      createdById: manager.id,
      name: "GitHub Deployment Sync",
      url: "https://ci.example.local/webhooks/worksphere",
      secretEncrypted: webhookSecretEncrypted,
      events: ["PROJECT_STATUS_CHANGED"],
      enabled: true,
    },
  });

  const deliverySeeds = [
    {
      id: "seed-wh-del-1",
      endpointId: slackWebhook.id,
      eventType: "TASK_STATUS_CHANGED",
      sourceId: "seed-task-launch-deck",
      idempotencyKey: "seed-wh-del-1",
      status: WebhookDeliveryStatus.SENT,
      attempts: 1,
      responseStatus: 200,
      lastError: null,
      sentAt: offsetDate(-1),
    },
    {
      id: "seed-wh-del-2",
      endpointId: ciWebhook.id,
      eventType: "PROJECT_STATUS_CHANGED",
      sourceId: "seed-project-security",
      idempotencyKey: "seed-wh-del-2",
      status: WebhookDeliveryStatus.SENT,
      attempts: 1,
      responseStatus: 202,
      lastError: null,
      sentAt: offsetDate(-2),
    },
    {
      id: "seed-wh-del-3",
      endpointId: slackWebhook.id,
      eventType: "TASK_CREATED",
      sourceId: "seed-task-gw-hmac",
      idempotencyKey: "seed-wh-del-3",
      status: WebhookDeliveryStatus.FAILED,
      attempts: 3,
      responseStatus: 504,
      lastError: "Upstream receiver timed out after 5000ms",
      sentAt: null,
    },
  ];
  for (const del of deliverySeeds) {
    await prisma.webhookDelivery.upsert({
      where: {
        organizationId_idempotencyKey: {
          organizationId: organization.id,
          idempotencyKey: del.idempotencyKey,
        },
      },
      update: { status: del.status },
      create: {
        id: del.id,
        organizationId: organization.id,
        endpointId: del.endpointId,
        eventType: del.eventType,
        sourceId: del.sourceId,
        idempotencyKey: del.idempotencyKey,
        status: del.status,
        attempts: del.attempts,
        responseStatus: del.responseStatus,
        lastError: del.lastError,
        payload: { event: del.eventType, sourceId: del.sourceId, synthetic: true },
        sentAt: del.sentAt,
      },
    });
  }

  console.log("Seeded synthetic WorkSphere workspace: tanaya-demo");
  console.log(
    "Demo accounts: owner@tanaya.example, pm@tanaya.example, member@tanaya.example, auditor@tanaya.example",
  );
  console.log(
    "All demo accounts use the password provided in SEED_USER_PASSWORD.",
  );
}

seed()
  .catch((error: unknown) => {
    console.error(
      "Seed failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
