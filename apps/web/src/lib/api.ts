export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  platformRole: string;
}

export interface AuthResult {
  accessToken: string;
  tokenType: "Bearer";
  user: AuthUser;
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  role: "OWNER" | "PROJECT_MANAGER" | "TEAM_MEMBER" | "AUDITOR";
}

export interface OrganizationSettings {
  organization: {
    id: string;
    name: string;
    slug: string;
    status: string;
    createdAt: string;
    updatedAt: string;
    counts: { members: number; projects: number; teams: number };
  };
  role: string;
  canManageSettings: boolean;
}

export interface PlatformOverview {
  organizations: { total: number; active: number; suspended: number };
  users: { total: number };
  projects: { total: number };
}

export interface PlatformOrganization {
  id: string;
  name: string;
  slug: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  counts: { members: number; projects: number; teams: number };
  owner: { id: string; name: string; email: string } | null;
}

export interface AuditLogRecord {
  id: string;
  action: string;
  targetType: string;
  targetId: string | null;
  requestId: string | null;
  details: unknown;
  createdAt: string;
  actor: { id: string; name: string; email: string } | null;
}

export interface OrganizationMember {
  userId: string;
  role: string;
  status: string;
  joinedAt: string;
  updatedAt: string;
  user: { id: string; name: string; email: string; platformRole: string };
  counts: { projects: number; teams: number };
}

export interface OrganizationInvitation {
  id: string;
  email: string;
  role: string;
  status: string;
  expiresAt: string;
  acceptedAt: string | null;
  createdAt: string;
  invitedBy: { id: string; name: string; email: string };
  acceptedBy: { id: string; name: string; email: string } | null;
}

export interface InvitationPreview {
  organization: { id: string; name: string };
  email: string;
  role: string;
  status: string;
  expiresAt: string;
}

export interface TeamRecord {
  id: string;
  name: string;
  description: string | null;
  leadUserId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  lead: { id: string; name: string; email: string } | null;
  members: {
    userId: string;
    joinedAt: string;
    user: { id: string; name: string; email: string };
  }[];
  counts: { members: number };
}

export interface TeamInput {
  name: string;
  description?: string | null;
  leadUserId?: string | null;
  memberUserIds?: string[];
}

export interface AnalyticsData {
  generatedAt: string;
  rangeDays: number;
  summary: {
    totalTasks: number;
    openTasks: number;
    completedTasks: number;
    overdueTasks: number;
    overdueRate: number;
    completionRate: number;
    averageCycleDays: number | null;
    medianCycleDays: number | null;
    completedInRange: number;
  };
  workload: {
    assigneeId: string | null;
    assigneeName: string;
    openTasks: number;
    weightedLoad: number;
    overdueTasks: number;
  }[];
  projects: {
    projectId: string;
    projectName: string;
    totalTasks: number;
    completedTasks: number;
    openTasks: number;
    overdueTasks: number;
    progress: number;
    healthScore: number | null;
    healthStatus: string;
  }[];
  deliveryTrend: { date: string; completed: number }[];
}

export interface NotificationRecord {
  id: string;
  type: string;
  title: string;
  body: string;
  readAt: string | null;
  createdAt: string;
  updatedAt: string;
  projectId: string | null;
  taskId: string | null;
  actor: { id: string; name: string; email: string } | null;
  project: { id: string; name: string } | null;
  task: { id: string; title: string } | null;
  delivery: {
    id: string;
    channel: string;
    status: string;
    attempts: number;
    sentAt: string | null;
  } | null;
}

export type WorkflowActionInput =
  | { type: "NOTIFY_USER"; userId: string; title?: string; body?: string }
  | { type: "ASSIGN_TASK"; userId: string }
  | { type: "SET_TASK_PRIORITY"; priority: string }
  | { type: "SET_TASK_STATUS"; status: string };

export interface WorkflowRuleRecord {
  id: string;
  name: string;
  event: string;
  conditions: Record<string, unknown>;
  actions: WorkflowActionInput[];
  enabled: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  createdBy: { id: string; name: string; email: string };
  counts: { executions: number };
}

export interface WorkflowExecutionRecord {
  id: string;
  event: string;
  status: string;
  attempts: number;
  sourceType: string;
  sourceId: string;
  payload: unknown;
  result: unknown;
  lastError: string | null;
  nextAttemptAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  rule: { id: string; name: string; event: string; enabled: boolean };
}

export interface WebhookEndpointRecord {
  id: string;
  name: string;
  url: string;
  events: string[];
  enabled: boolean;
  version: number;
  createdAt: string;
  updatedAt: string;
  createdBy: { id: string; name: string; email: string };
  counts: { deliveries: number };
}

export interface WebhookDeliveryRecord {
  id: string;
  eventType: string;
  sourceId: string;
  idempotencyKey: string;
  status: string;
  attempts: number;
  responseStatus: number | null;
  lastError: string | null;
  payload: unknown;
  nextAttemptAt: string;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
  endpoint: { id: string; name: string; url: string; enabled: boolean };
}

export interface ExportJobRecord {
  id: string;
  type: string;
  format: string;
  status: string;
  filters: unknown;
  fileName: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  error: string | null;
  expiresAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
  requestedBy: { id: string; name: string; email: string };
}

export interface DashboardData {
  organization: { id: string; name: string };
  summary: {
    totalProjects: number;
    activeProjects: number;
    completedTasks: number;
    completedThisWeek: number;
    teamMembers: number;
    overdueTasks: number;
    totalTasks: number;
  };
  taskDistribution: { status: string; count: number }[];
  projectProgress: ProjectSummary[];
  recentProjects: ProjectSummary[];
  recentTasks: RecentTask[];
  recentActivity: ActivityItem[];
}

export interface ProjectSummary {
  id: string;
  name: string;
  status: string;
  ownerName: string;
  dueDate: string | null;
  totalTasks: number;
  completedTasks: number;
  progress: number;
}

export interface ProjectRecord {
  id: string;
  name: string;
  description: string | null;
  status: string;
  startDate: string | null;
  dueDate: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  ownerName: string;
  totalTasks: number;
  completedTasks: number;
  progress: number;
  canManage: boolean;
}

export interface ProjectUpdateInput {
  name?: string;
  description?: string | null;
  status?: string;
  startDate?: string | null;
  dueDate?: string | null;
}

export interface ProjectMembershipRecord {
  userId: string;
  accessRole: string;
  createdAt: string;
  organizationRole: string;
  status: string;
  user: { id: string; name: string; email: string };
}

export interface EligibleProjectMember {
  id: string;
  name: string;
  email: string;
  role: string;
}

export type CreatedProject = Pick<
  ProjectRecord,
  | "id"
  | "name"
  | "description"
  | "status"
  | "startDate"
  | "dueDate"
  | "version"
  | "createdAt"
>;

export interface RecentTask {
  id: string;
  title: string;
  description?: string | null;
  status: string;
  priority: string;
  startDate: string | null;
  dueDate: string | null;
  updatedAt: string;
  version: number;
  project: { id: string; name: string };
  assignee: { id: string; name: string } | null;
}

export interface ProjectTaskMember {
  id: string;
  name: string;
  email: string;
  accessRole: string;
}

export interface Milestone {
  id: string;
  name: string;
  description: string | null;
  status: string;
  startDate: string | null;
  dueDate: string | null;
  completedAt: string | null;
  position: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  owner: { id: string; name: string; email: string } | null;
  project: { id: string; name: string };
  counts: { tasks: number; completedTasks: number };
  canUpdate: boolean;
}

export interface MilestoneInput {
  name: string;
  description?: string | null;
  status?: string;
  ownerId?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
}

export interface TaskSubtask {
  id: string;
  title: string;
  status: string;
  priority: string;
  dueDate: string | null;
  version: number;
  assignee: { id: string; name: string; email: string } | null;
}

export interface TaskCommentReaction {
  emoji: string;
  count: number;
  reactedByMe: boolean;
}

export interface TaskComment {
  id: string;
  body: string;
  parentId: string | null;
  authorId: string;
  createdAt: string;
  updatedAt: string;
  author: { id: string; name: string; email: string };
  mentions: { id: string; name: string; email: string }[];
  reactions: TaskCommentReaction[];
  canEdit: boolean;
  canDelete: boolean;
  replies: TaskComment[];
}

export interface TaskAttachment {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  createdAt: string;
  uploadedById: string;
  uploadedBy: { id: string; name: string; email: string };
  canDelete: boolean;
}

export interface CreateTaskCommentInput {
  body: string;
  parentId?: string | null;
  mentionUserIds?: string[];
}

export interface TaskDetail {
  id: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  startDate: string | null;
  dueDate: string | null;
  completedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  project: { id: string; name: string };
  assignee: { id: string; name: string; email: string } | null;
  createdBy: { id: string; name: string };
  parent: { id: string; title: string } | null;
  subtasks: TaskSubtask[];
  activity: {
    id: string;
    action: string;
    details: unknown;
    createdAt: string;
    actor: { id: string; name: string } | null;
  }[];
  counts: { subtasks: number; comments: number; attachments: number };
  canUpdate: boolean;
}

export interface CreateSubtaskInput {
  title: string;
  assigneeId?: string | null;
}

export interface TaskEditInput {
  title: string;
  description: string | null;
  status: string;
  priority: string;
  assigneeId: string | null;
  startDate: string | null;
  dueDate: string | null;
}

export interface AssignedTask extends Omit<RecentTask, "assignee"> {
  completedAt: string | null;
  canUpdate: boolean;
}

export interface MyTasksData {
  tasks: AssignedTask[];
  summary: {
    total: number;
    dueToday: number;
    overdue: number;
    inProgress: number;
    completed: number;
  };
}

export interface BoardTask extends Omit<RecentTask, "assignee"> {
  description: string | null;
  completedAt: string | null;
  position: number;
  createdAt: string;
  canUpdate: boolean;
  assignee: { id: string; name: string; email: string } | null;
  _count: { children: number; comments: number };
}

export interface ActivityItem {
  id: string;
  action: string;
  actorName: string;
  projectName: string;
  taskTitle: string | null;
  createdAt: string;
}

interface ApiEnvelope<T> {
  data?: T;
  error?: { code?: string; message?: string; currentVersion?: number };
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

async function request<T>(
  path: string,
  options: { token?: string; method?: string; body?: unknown } = {},
): Promise<T> {
  const headers = new Headers();
  if (options.token) headers.set("Authorization", `Bearer ${options.token}`);
  const isFormData =
    typeof FormData !== "undefined" && options.body instanceof FormData;
  if (options.body !== undefined && !isFormData)
    headers.set("Content-Type", "application/json");

  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method: options.method ?? "GET",
      headers,
      body:
        options.body === undefined
          ? undefined
          : isFormData
            ? (options.body as FormData)
            : JSON.stringify(options.body),
      credentials: "include",
      cache: "no-store",
    });
  } catch {
    throw new ApiError(
      "WorkSphere API is unavailable. Check that the API service is running.",
      0,
    );
  }

  const payload = (await response.json().catch(() => ({}))) as ApiEnvelope<T>;
  if (!response.ok || payload.data === undefined) {
    throw new ApiError(
      payload.error?.message ?? "The request could not be completed.",
      response.status,
      payload.error?.code,
    );
  }
  return payload.data;
}

let refreshInFlight: Promise<AuthResult | null> | undefined;

export function refreshSession(): Promise<AuthResult | null> {
  refreshInFlight ??= request<AuthResult>("/auth/refresh", { method: "POST" })
    .catch(() => null)
    .finally(() => {
      refreshInFlight = undefined;
    });
  return refreshInFlight;
}

export const api = {
  login(email: string, password: string) {
    return request<AuthResult>("/auth/login", {
      method: "POST",
      body: { email, password },
    });
  },
  logout() {
    return request<never>("/auth/logout", { method: "POST" }).catch(
      () => undefined,
    );
  },
  updateProfile(token: string, name: string) {
    return request<{ user: AuthUser }>("/auth/me", {
      token,
      method: "PATCH",
      body: { name },
    });
  },
  organizations(token: string) {
    return request<{ organizations: Organization[] }>("/auth/organizations", {
      token,
    });
  },
  validateInvitation(token: string) {
    return request<{ invitation: InvitationPreview; valid: boolean }>(
      `/auth/invitations/validate?token=${encodeURIComponent(token)}`,
    );
  },
  acceptInvitationAuthenticated(token: string, invitationToken: string) {
    return request<{ organizationId: string; role: string }>(
      "/auth/invitations/accept-authenticated",
      { token, method: "POST", body: { token: invitationToken } },
    );
  },
  acceptInvitation(invitationToken: string, name: string, password: string) {
    return request<AuthResult>("/auth/invitations/accept", {
      method: "POST",
      body: { token: invitationToken, name, password },
    });
  },
  organizationMembers(token: string, organizationId: string) {
    return request<{ members: OrganizationMember[] }>(
      `/organizations/${organizationId}/members`,
      { token },
    );
  },
  updateOrganizationMember(
    token: string,
    organizationId: string,
    userId: string,
    data: { role?: string; status?: string },
  ) {
    return request<{ member: OrganizationMember }>(
      `/organizations/${organizationId}/members/${userId}`,
      { token, method: "PATCH", body: data },
    );
  },
  organizationInvitations(token: string, organizationId: string) {
    return request<{ invitations: OrganizationInvitation[] }>(
      `/organizations/${organizationId}/invitations`,
      { token },
    );
  },
  createOrganizationInvitation(
    token: string,
    organizationId: string,
    data: { email: string; role: string },
  ) {
    return request<{
      invitation: OrganizationInvitation;
      token: string;
      acceptancePath: string;
    }>(`/organizations/${organizationId}/invitations`, {
      token,
      method: "POST",
      body: data,
    });
  },
  resendOrganizationInvitation(
    token: string,
    organizationId: string,
    invitationId: string,
  ) {
    return request<{
      invitation: OrganizationInvitation;
      token: string;
      acceptancePath: string;
    }>(`/organizations/${organizationId}/invitations/${invitationId}/resend`, {
      token,
      method: "POST",
    });
  },
  revokeOrganizationInvitation(
    token: string,
    organizationId: string,
    invitationId: string,
  ) {
    return request<{
      invitation?: OrganizationInvitation;
      deleted: boolean;
      id: string;
    }>(`/organizations/${organizationId}/invitations/${invitationId}`, {
      token,
      method: "DELETE",
    });
  },
  teams(token: string, organizationId: string) {
    return request<{
      teams: TeamRecord[];
      eligibleMembers: EligibleProjectMember[];
      canManage: boolean;
    }>(`/organizations/${organizationId}/teams`, { token });
  },
  team(token: string, organizationId: string, teamId: string) {
    return request<{
      team: TeamRecord;
      eligibleMembers: EligibleProjectMember[];
      canManage: boolean;
    }>(`/organizations/${organizationId}/teams/${teamId}`, { token });
  },
  createTeam(token: string, organizationId: string, data: TeamInput) {
    return request<{ team: TeamRecord }>(
      `/organizations/${organizationId}/teams`,
      { token, method: "POST", body: data },
    );
  },
  updateTeam(
    token: string,
    organizationId: string,
    teamId: string,
    data: TeamInput,
    expectedVersion: number,
  ) {
    return request<{ team: TeamRecord }>(
      `/organizations/${organizationId}/teams/${teamId}`,
      { token, method: "PATCH", body: { ...data, expectedVersion } },
    );
  },
  deleteTeam(token: string, organizationId: string, teamId: string) {
    return request<{ deleted: boolean; id: string }>(
      `/organizations/${organizationId}/teams/${teamId}`,
      { token, method: "DELETE" },
    );
  },
  addTeamMember(
    token: string,
    organizationId: string,
    teamId: string,
    userId: string,
  ) {
    return request<{ team: TeamRecord }>(
      `/organizations/${organizationId}/teams/${teamId}/members`,
      { token, method: "POST", body: { userId } },
    );
  },
  removeTeamMember(
    token: string,
    organizationId: string,
    teamId: string,
    userId: string,
  ) {
    return request<{ deleted: boolean; id: string }>(
      `/organizations/${organizationId}/teams/${teamId}/members/${userId}`,
      { token, method: "DELETE" },
    );
  },
  organizationSettings(token: string, organizationId: string) {
    return request<OrganizationSettings>(
      `/organizations/${organizationId}/settings`,
      { token },
    );
  },
  updateOrganizationSettings(
    token: string,
    organizationId: string,
    name: string,
  ) {
    return request<OrganizationSettings>(
      `/organizations/${organizationId}/settings`,
      { token, method: "PATCH", body: { name } },
    );
  },
  platformOverview(token: string) {
    return request<PlatformOverview>("/platform/overview", { token });
  },
  platformOrganizations(token: string) {
    return request<{ organizations: PlatformOrganization[] }>(
      "/platform/organizations",
      { token },
    );
  },
  setPlatformOrganizationStatus(
    token: string,
    organizationId: string,
    status: string,
  ) {
    return request<{
      organization: {
        id: string;
        name: string;
        slug: string;
        status: string;
        updatedAt: string;
      };
    }>(`/platform/organizations/${organizationId}/status`, {
      token,
      method: "PATCH",
      body: { status },
    });
  },
  organizationAuditLogs(token: string, organizationId: string, limit = 100) {
    return request<{ auditLogs: AuditLogRecord[] }>(
      `/organizations/${organizationId}/audit-logs?limit=${limit}`,
      { token },
    );
  },
  notifications(token: string, organizationId: string, unreadOnly = false) {
    return request<{ notifications: NotificationRecord[] }>(
      `/organizations/${organizationId}/notifications?limit=100${unreadOnly ? "&unreadOnly=true" : ""}`,
      { token },
    );
  },
  unreadNotificationCount(token: string, organizationId: string) {
    return request<{ count: number }>(
      `/organizations/${organizationId}/notifications/unread-count`,
      { token },
    );
  },
  markNotificationRead(
    token: string,
    organizationId: string,
    notificationId: string,
  ) {
    return request<{ notification: NotificationRecord }>(
      `/organizations/${organizationId}/notifications/${notificationId}/read`,
      { token, method: "PATCH", body: { read: true } },
    );
  },
  markAllNotificationsRead(token: string, organizationId: string) {
    return request<{ updated: number }>(
      `/organizations/${organizationId}/notifications/read-all`,
      { token, method: "POST" },
    );
  },
  workflows(token: string, organizationId: string) {
    return request<{ workflows: WorkflowRuleRecord[] }>(
      `/organizations/${organizationId}/workflows`,
      { token },
    );
  },
  createWorkflow(
    token: string,
    organizationId: string,
    data: {
      name: string;
      event: string;
      enabled?: boolean;
      conditions: Record<string, string>;
      actions: WorkflowActionInput[];
    },
  ) {
    return request<{ workflow: WorkflowRuleRecord }>(
      `/organizations/${organizationId}/workflows`,
      { token, method: "POST", body: data },
    );
  },
  updateWorkflow(
    token: string,
    organizationId: string,
    workflowId: string,
    data: {
      name: string;
      event: string;
      enabled?: boolean;
      conditions: Record<string, string>;
      actions: WorkflowActionInput[];
    },
    expectedVersion: number,
  ) {
    return request<{ workflow: WorkflowRuleRecord }>(
      `/organizations/${organizationId}/workflows/${workflowId}`,
      { token, method: "PATCH", body: { ...data, expectedVersion } },
    );
  },
  deleteWorkflow(token: string, organizationId: string, workflowId: string) {
    return request<{ deleted: boolean; id: string }>(
      `/organizations/${organizationId}/workflows/${workflowId}`,
      { token, method: "DELETE" },
    );
  },
  workflowExecutions(token: string, organizationId: string) {
    return request<{ executions: WorkflowExecutionRecord[] }>(
      `/organizations/${organizationId}/workflow-executions`,
      { token },
    );
  },
  retryWorkflowExecution(
    token: string,
    organizationId: string,
    executionId: string,
  ) {
    return request<{ execution: WorkflowExecutionRecord }>(
      `/organizations/${organizationId}/workflow-executions/${executionId}/retry`,
      { token, method: "POST" },
    );
  },
  createRealtimeTicket(token: string, organizationId: string) {
    return request<{ ticket: string; expiresAt: string }>(
      `/organizations/${organizationId}/realtime-tickets`,
      { token, method: "POST" },
    );
  },
  webhooks(token: string, organizationId: string) {
    return request<{ webhooks: WebhookEndpointRecord[] }>(
      `/organizations/${organizationId}/webhooks`,
      { token },
    );
  },
  createWebhook(
    token: string,
    organizationId: string,
    data: { name: string; url: string; events: string[]; enabled?: boolean },
  ) {
    return request<{ webhook: WebhookEndpointRecord; secret: string }>(
      `/organizations/${organizationId}/webhooks`,
      { token, method: "POST", body: data },
    );
  },
  updateWebhook(
    token: string,
    organizationId: string,
    webhookId: string,
    data: {
      name?: string;
      url?: string;
      events?: string[];
      enabled?: boolean;
    },
    expectedVersion: number,
  ) {
    return request<{ webhook: WebhookEndpointRecord }>(
      `/organizations/${organizationId}/webhooks/${webhookId}`,
      { token, method: "PATCH", body: { ...data, expectedVersion } },
    );
  },
  deleteWebhook(token: string, organizationId: string, webhookId: string) {
    return request<{ deleted: boolean; id: string }>(
      `/organizations/${organizationId}/webhooks/${webhookId}`,
      { token, method: "DELETE" },
    );
  },
  testWebhook(token: string, organizationId: string, webhookId: string) {
    return request<{ delivery: WebhookDeliveryRecord }>(
      `/organizations/${organizationId}/webhooks/${webhookId}/test`,
      { token, method: "POST" },
    );
  },
  webhookDeliveries(token: string, organizationId: string) {
    return request<{ deliveries: WebhookDeliveryRecord[] }>(
      `/organizations/${organizationId}/webhook-deliveries`,
      { token },
    );
  },
  retryWebhookDelivery(
    token: string,
    organizationId: string,
    deliveryId: string,
  ) {
    return request<{ delivery: WebhookDeliveryRecord }>(
      `/organizations/${organizationId}/webhook-deliveries/${deliveryId}/retry`,
      { token, method: "POST" },
    );
  },
  exports(token: string, organizationId: string) {
    return request<{ exports: ExportJobRecord[] }>(
      `/organizations/${organizationId}/exports`,
      { token },
    );
  },
  createExport(
    token: string,
    organizationId: string,
    data: {
      type: string;
      format: string;
      filters: Record<string, string>;
    },
  ) {
    return request<{ exportJob: ExportJobRecord }>(
      `/organizations/${organizationId}/exports`,
      { token, method: "POST", body: data },
    );
  },
  async downloadExport(
    token: string,
    organizationId: string,
    exportId: string,
  ): Promise<Blob> {
    let response: Response;
    try {
      response = await fetch(
        `${API_BASE_URL}/organizations/${organizationId}/exports/${exportId}/download`,
        {
          headers: { Authorization: `Bearer ${token}` },
          credentials: "include",
          cache: "no-store",
        },
      );
    } catch {
      throw new ApiError(
        "WorkSphere API is unavailable. Check that the API service is running.",
        0,
      );
    }
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as ApiEnvelope<
        Record<string, never>
      >;
      throw new ApiError(
        payload.error?.message ?? "The export could not be downloaded.",
        response.status,
        payload.error?.code,
      );
    }
    return response.blob();
  },
  deleteExport(token: string, organizationId: string, exportId: string) {
    return request<{ deleted: boolean; id: string }>(
      `/organizations/${organizationId}/exports/${exportId}`,
      { token, method: "DELETE" },
    );
  },
  analytics(token: string, organizationId: string, rangeDays = 30) {
    return request<AnalyticsData>(
      `/organizations/${organizationId}/analytics?rangeDays=${rangeDays}`,
      { token },
    );
  },
  dashboard(token: string, organizationId: string) {
    return request<DashboardData>(
      `/organizations/${organizationId}/dashboard`,
      { token },
    );
  },
  projects(token: string, organizationId: string) {
    return request<{ projects: ProjectRecord[] }>(
      `/organizations/${organizationId}/projects`,
      { token },
    );
  },
  myTasks(token: string, organizationId: string) {
    return request<MyTasksData>(`/organizations/${organizationId}/tasks`, {
      token,
    });
  },
  projectTasks(token: string, organizationId: string, projectId: string) {
    return request<{ tasks: BoardTask[] }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks`,
      { token },
    );
  },
  taskDetails(
    token: string,
    organizationId: string,
    projectId: string,
    taskId: string,
  ) {
    return request<{ task: TaskDetail }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks/${taskId}`,
      { token },
    );
  },
  updateTask(
    token: string,
    organizationId: string,
    projectId: string,
    taskId: string,
    data: TaskEditInput,
    expectedVersion: number,
  ) {
    return request<{ task: Pick<TaskDetail, "id" | "version" | "updatedAt"> }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks/${taskId}`,
      { token, method: "PATCH", body: { ...data, expectedVersion } },
    );
  },
  createSubtask(
    token: string,
    organizationId: string,
    projectId: string,
    taskId: string,
    data: CreateSubtaskInput,
  ) {
    return request<{ subtask: TaskSubtask }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks/${taskId}/subtasks`,
      { token, method: "POST", body: data },
    );
  },
  updateSubtaskStatus(
    token: string,
    organizationId: string,
    projectId: string,
    taskId: string,
    subtaskId: string,
    status: "TODO" | "DONE",
    expectedVersion: number,
  ) {
    return request<{
      subtask: Pick<TaskSubtask, "id" | "title" | "status" | "version"> & {
        completedAt: string | null;
        updatedAt: string;
      };
    }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks/${taskId}/subtasks/${subtaskId}/status`,
      { token, method: "PATCH", body: { status, expectedVersion } },
    );
  },
  taskComments(
    token: string,
    organizationId: string,
    projectId: string,
    taskId: string,
  ) {
    return request<{ comments: TaskComment[] }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks/${taskId}/comments`,
      { token },
    );
  },
  createTaskComment(
    token: string,
    organizationId: string,
    projectId: string,
    taskId: string,
    data: CreateTaskCommentInput,
  ) {
    return request<{ comment: TaskComment }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks/${taskId}/comments`,
      { token, method: "POST", body: data },
    );
  },
  setTaskCommentReaction(
    token: string,
    organizationId: string,
    projectId: string,
    taskId: string,
    commentId: string,
    emoji: string,
  ) {
    return request<{
      commentId: string;
      reactions: TaskCommentReaction[];
    }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks/${taskId}/comments/${commentId}/reactions`,
      { token, method: "PUT", body: { emoji } },
    );
  },
  removeTaskCommentReaction(
    token: string,
    organizationId: string,
    projectId: string,
    taskId: string,
    commentId: string,
    emoji: string,
  ) {
    return request<{
      commentId: string;
      reactions: TaskCommentReaction[];
    }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks/${taskId}/comments/${commentId}/reactions`,
      { token, method: "DELETE", body: { emoji } },
    );
  },
  updateTaskComment(
    token: string,
    organizationId: string,
    projectId: string,
    taskId: string,
    commentId: string,
    body: string,
  ) {
    return request<{ comment: TaskComment }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks/${taskId}/comments/${commentId}`,
      { token, method: "PATCH", body: { body } },
    );
  },
  deleteTaskComment(
    token: string,
    organizationId: string,
    projectId: string,
    taskId: string,
    commentId: string,
  ) {
    return request<{ deleted: boolean; id: string }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks/${taskId}/comments/${commentId}`,
      { token, method: "DELETE" },
    );
  },
  taskAttachments(
    token: string,
    organizationId: string,
    projectId: string,
    taskId: string,
  ) {
    return request<{ attachments: TaskAttachment[] }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks/${taskId}/attachments`,
      { token },
    );
  },
  uploadTaskAttachment(
    token: string,
    organizationId: string,
    projectId: string,
    taskId: string,
    file: File,
  ) {
    const formData = new FormData();
    formData.append("file", file);
    return request<{ attachment: TaskAttachment }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks/${taskId}/attachments`,
      { token, method: "POST", body: formData },
    );
  },
  async downloadTaskAttachment(
    token: string,
    organizationId: string,
    projectId: string,
    taskId: string,
    attachmentId: string,
    inline = false,
  ): Promise<Blob> {
    const path = `/organizations/${organizationId}/projects/${projectId}/tasks/${taskId}/attachments/${attachmentId}/download${inline ? "?inline=1" : ""}`;
    let response: Response;
    try {
      response = await fetch(`${API_BASE_URL}${path}`, {
        headers: { Authorization: `Bearer ${token}` },
        credentials: "include",
        cache: "no-store",
      });
    } catch {
      throw new ApiError(
        "WorkSphere API is unavailable. Check that the API service is running.",
        0,
      );
    }
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as ApiEnvelope<
        Record<string, never>
      >;
      throw new ApiError(
        payload.error?.message ?? "The attachment could not be downloaded.",
        response.status,
        payload.error?.code,
      );
    }
    return response.blob();
  },
  deleteTaskAttachment(
    token: string,
    organizationId: string,
    projectId: string,
    taskId: string,
    attachmentId: string,
  ) {
    return request<{ deleted: boolean; id: string }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks/${taskId}/attachments/${attachmentId}`,
      { token, method: "DELETE" },
    );
  },
  projectMembers(token: string, organizationId: string, projectId: string) {
    return request<{ members: ProjectTaskMember[] }>(
      `/organizations/${organizationId}/projects/${projectId}/members`,
      { token },
    );
  },
  milestones(token: string, organizationId: string, projectId: string) {
    return request<{ milestones: Milestone[]; canUpdate: boolean }>(
      `/organizations/${organizationId}/projects/${projectId}/milestones`,
      { token },
    );
  },
  createMilestone(
    token: string,
    organizationId: string,
    projectId: string,
    data: MilestoneInput,
  ) {
    return request<{ milestone: Milestone }>(
      `/organizations/${organizationId}/projects/${projectId}/milestones`,
      { token, method: "POST", body: data },
    );
  },
  updateMilestone(
    token: string,
    organizationId: string,
    projectId: string,
    milestoneId: string,
    data: MilestoneInput,
    expectedVersion: number,
  ) {
    return request<{ milestone: Milestone }>(
      `/organizations/${organizationId}/projects/${projectId}/milestones/${milestoneId}`,
      { token, method: "PATCH", body: { ...data, expectedVersion } },
    );
  },
  deleteMilestone(
    token: string,
    organizationId: string,
    projectId: string,
    milestoneId: string,
  ) {
    return request<{ deleted: boolean; id: string }>(
      `/organizations/${organizationId}/projects/${projectId}/milestones/${milestoneId}`,
      { token, method: "DELETE" },
    );
  },
  updateProject(
    token: string,
    organizationId: string,
    projectId: string,
    data: ProjectUpdateInput,
    expectedVersion: number,
  ) {
    return request<{ project: ProjectRecord }>(
      `/organizations/${organizationId}/projects/${projectId}`,
      { token, method: "PATCH", body: { ...data, expectedVersion } },
    );
  },
  projectMemberships(token: string, organizationId: string, projectId: string) {
    return request<{
      memberships: ProjectMembershipRecord[];
      eligibleMembers: EligibleProjectMember[];
      canManage: boolean;
    }>(`/organizations/${organizationId}/projects/${projectId}/memberships`, {
      token,
    });
  },
  addProjectMember(
    token: string,
    organizationId: string,
    projectId: string,
    userId: string,
    accessRole: string,
  ) {
    return request<{ membership: ProjectMembershipRecord }>(
      `/organizations/${organizationId}/projects/${projectId}/members`,
      { token, method: "POST", body: { userId, accessRole } },
    );
  },
  updateProjectMember(
    token: string,
    organizationId: string,
    projectId: string,
    userId: string,
    accessRole: string,
  ) {
    return request<{ membership: ProjectMembershipRecord }>(
      `/organizations/${organizationId}/projects/${projectId}/members/${userId}`,
      { token, method: "PATCH", body: { accessRole } },
    );
  },
  removeProjectMember(
    token: string,
    organizationId: string,
    projectId: string,
    userId: string,
  ) {
    return request<{ deleted: boolean; id: string }>(
      `/organizations/${organizationId}/projects/${projectId}/members/${userId}`,
      { token, method: "DELETE" },
    );
  },
  createProject(
    token: string,
    organizationId: string,
    data: {
      name: string;
      description?: string;
      startDate?: string;
      dueDate?: string;
    },
  ) {
    return request<{ project: CreatedProject }>(
      `/organizations/${organizationId}/projects`,
      { token, method: "POST", body: data },
    );
  },
  createTask(
    token: string,
    organizationId: string,
    projectId: string,
    data: {
      title: string;
      description?: string;
      priority: string;
      status?: string;
      assigneeId?: string;
      startDate?: string;
      dueDate?: string;
    },
  ) {
    return request<{ task: RecentTask }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks`,
      { token, method: "POST", body: data },
    );
  },
  updateTaskStatus(
    token: string,
    organizationId: string,
    projectId: string,
    taskId: string,
    status: string,
    expectedVersion: number,
  ) {
    return request<{ task: RecentTask }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks/${taskId}/status`,
      {
        token,
        method: "PATCH",
        body: { status, expectedVersion },
      },
    );
  },
  bulkUpdateTaskStatus(
    token: string,
    organizationId: string,
    projectId: string,
    tasks: { id: string; expectedVersion: number }[],
    status: string,
  ) {
    return request<{ updatedCount: number }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks/bulk-status`,
      { token, method: "PATCH", body: { tasks, status } },
    );
  },
  updateTaskDueDate(
    token: string,
    organizationId: string,
    projectId: string,
    taskId: string,
    dueDate: string | null,
    expectedVersion: number,
  ) {
    return request<{
      task: Pick<
        BoardTask,
        "id" | "title" | "dueDate" | "version" | "updatedAt"
      >;
    }>(
      `/organizations/${organizationId}/projects/${projectId}/tasks/${taskId}/due-date`,
      { token, method: "PATCH", body: { dueDate, expectedVersion } },
    );
  },
};
