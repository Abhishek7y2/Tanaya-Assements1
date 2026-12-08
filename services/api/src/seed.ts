import "dotenv/config";
import {
  ActivityAction,
  MembershipStatus,
  OrganizationRole,
  PrismaClient,
  ProjectAccessRole,
  ProjectStatus,
  TaskPriority,
  TaskStatus,
} from "@prisma/client";
import { hashPassword } from "./security/password.js";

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
