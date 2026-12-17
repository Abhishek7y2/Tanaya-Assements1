"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { InviteScreen, LoginScreen } from "../../components/auth-screens";
import { dateLabel, displayRole } from "../../lib/format";
import {
  API_BASE_URL,
  api,
  ApiError,
  refreshSession,
  type AnalyticsData,
  type AssignedTask,
  type ActivityItem,
  type AuditLogRecord,
  type AuthUser,
  type BoardTask,
  type DashboardData,
  type ExportJobRecord,
  type Milestone,
  type MilestoneInput,
  type Organization,
  type OrganizationInvitation,
  type OrganizationMember,
  type OrganizationSettings,
  type ProjectMembershipRecord,
  type ProjectRecord,
  type ProjectTaskMember,
  type ProjectUpdateInput,
  type MyTasksData,
  type NotificationRecord,
  type RecentTask,
  type CreateSubtaskInput,
  type CreateTaskCommentInput,
  type TaskAttachment,
  type TaskComment,
  type TaskDetail,
  type TaskEditInput,
  type TaskSubtask,
  type TeamInput,
  type TeamRecord,
  type WebhookDeliveryRecord,
  type WebhookEndpointRecord,
  type WorkflowActionInput,
  type WorkflowExecutionRecord,
  type WorkflowRuleRecord,
} from "../../lib/api";

type Screen = "checking" | "login" | "dashboard" | "invite";
type WorkspaceView =
  | "overview"
  | "projects"
  | "tasks"
  | "board"
  | "list"
  | "calendar"
  | "milestones"
  | "members"
  | "teams"
  | "analytics"
  | "notifications"
  | "automations"
  | "integrations"
  | "reports"
  | "settings"
  | "audit";
type TaskUpdateTarget = Pick<RecentTask, "id" | "version" | "project">;
type TaskDetailTarget = Pick<RecentTask, "id" | "project">;
type DueDateUpdateTarget = Pick<BoardTask, "id" | "project" | "version">;
type CreateTaskInput = {
  title: string;
  description?: string;
  assigneeId?: string;
  priority: string;
  status: string;
  startDate?: string;
  dueDate?: string;
};
type TaskListSortField =
  "title" | "assignee" | "dueDate" | "priority" | "status";
const taskStatuses = ["TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED", "DONE"];
const commentReactionEmojis = ["👍", "❤️", "🎉", "👀"];
const emptyMyTasks: MyTasksData = {
  tasks: [],
  summary: { total: 0, dueToday: 0, overdue: 0, inProgress: 0, completed: 0 },
};

function initials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    TODO: "To do",
    IN_PROGRESS: "In progress",
    IN_REVIEW: "In review",
    BLOCKED: "Blocked",
    DONE: "Completed",
    NOT_STARTED: "Not started",
    ACTIVE: "Active",
    PLANNING: "Planning",
    ON_HOLD: "On hold",
    COMPLETED: "Completed",
    ARCHIVED: "Archived",
  };
  return labels[status] ?? status;
}

function statusTone(status: string): string {
  if (status === "DONE" || status === "COMPLETED" || status === "ACTIVE")
    return "green";
  if (status === "IN_PROGRESS" || status === "IN_REVIEW") return "purple";
  if (status === "BLOCKED" || status === "ON_HOLD") return "amber";
  return "slate";
}

function activityDescription(action: string): string {
  const descriptions: Record<string, string> = {
    TASK_CREATED: "created this task",
    TASK_UPDATED: "updated this task",
    TASK_ASSIGNED: "changed the assignee",
    TASK_COMPLETED: "completed this task",
    COMMENT_ADDED: "added a comment",
    ATTACHMENT_ADDED: "added an attachment",
  };
  return descriptions[action] ?? displayRole(action).toLowerCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function renderCommentBody(
  body: string,
  mentions: TaskComment["mentions"],
): ReactNode {
  if (!mentions.length) return body;
  const tokens = mentions
    .map((mention) => `@${mention.name}`)
    .sort((a, b) => b.length - a.length);
  const pattern = new RegExp(`(${tokens.map(escapeRegExp).join("|")})`, "g");
  return body.split(pattern).map((part, index) =>
    tokens.includes(part) ? (
      <span className="comment-mention" key={index}>
        {part}
      </span>
    ) : (
      part
    ),
  );
}

function formatFileSize(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024)
    return `${(sizeBytes / 1024).toFixed(1).replace(/\.0$/, "")} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}

function calendarDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function localCalendarDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function calendarWeekdayLabel(date: Date): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    timeZone: "UTC",
  }).format(date);
}

function buildCalendarDays(anchor: Date, mode: "month" | "week"): Date[] {
  const first =
    mode === "month"
      ? new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), 1))
      : new Date(
          Date.UTC(
            anchor.getUTCFullYear(),
            anchor.getUTCMonth(),
            anchor.getUTCDate(),
          ),
        );
  const mondayOffset = (first.getUTCDay() + 6) % 7;
  first.setUTCDate(first.getUTCDate() - mondayOffset);
  const dayCount = mode === "month" ? 42 : 7;
  return Array.from({ length: dayCount }, (_, index) => {
    const day = new Date(first);
    day.setUTCDate(first.getUTCDate() + index);
    return day;
  });
}

function dueDateKey(value: string | null): string {
  return value?.slice(0, 10) ?? "";
}

function isDueToday(value: string | null): boolean {
  return dueDateKey(value) === new Date().toISOString().slice(0, 10);
}

function isOverdue(value: string | null): boolean {
  const dueDate = dueDateKey(value);
  return Boolean(dueDate && dueDate < new Date().toISOString().slice(0, 10));
}

function isUpcoming(value: string | null): boolean {
  const dueDate = dueDateKey(value);
  return Boolean(dueDate && dueDate > new Date().toISOString().slice(0, 10));
}

function relativeTime(value: string): string {
  const seconds = Math.max(
    0,
    Math.floor((Date.now() - new Date(value).getTime()) / 1000),
  );
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} hr ago`;
  return `${Math.floor(seconds / 86400)} days ago`;
}

function activityText(item: ActivityItem): string {
  const actionText: Record<string, string> = {
    TASK_CREATED: "created a task in",
    TASK_UPDATED: "updated a task in",
    TASK_COMPLETED: "completed a task in",
    TASK_ASSIGNED: "assigned a task in",
    PROJECT_CREATED: "created",
    PROJECT_UPDATED: "updated",
    COMMENT_ADDED: "commented in",
    MEMBER_JOINED: "joined",
  };
  return actionText[item.action] ?? "updated";
}

function BrandMark() {
  return (
    <span aria-hidden="true" className="brand-mark">
      <svg
        fill="none"
        height="22"
        viewBox="0 0 32 32"
        width="22"
        xmlns="http://www.w3.org/2000/svg"
      >
        <circle
          cx="16"
          cy="16"
          r="12.5"
          stroke="rgba(255,255,255,0.35)"
          strokeWidth="1.8"
        />
        <path
          d="M8.5 11.5L12.2 21.5L16 13.5L19.8 21.5L23.5 11.5"
          stroke="#FFFFFF"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth="2.5"
        />
        <circle cx="24.5" cy="7.5" fill="#38BDF8" r="2.2" />
      </svg>
    </span>
  );
}

function NavButton({
  children,
  active = false,
  disabled = false,
  onClick,
}: {
  children: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      aria-current={active ? "page" : undefined}
      className={`nav-item${active ? " active" : ""}`}
      disabled={disabled}
      onClick={onClick}
      title={
        disabled ? "This screen is planned but not available yet." : undefined
      }
      type="button"
    >
      {children}
    </button>
  );
}

function Dashboard({
  user,
  view,
  realtimeVersion,
  organizations,
  organizationId,
  dashboard,
  projects,
  boardTasks,
  boardProjectId,
  calendarTasks,
  calendarLoading,
  assignedTasks,
  taskSummary,
  loading,
  projectsLoading,
  tasksLoading,
  boardLoading,
  canCreateProject,
  onOpenProjects,
  onOpenTasks,
  onOpenBoard,
  onOpenTaskList,
  onOpenCalendar,
  onOpenMilestones,
  onOpenMembers,
  onOpenTeams,
  onOpenAnalytics,
  onOpenNotifications,
  onOpenAutomations,
  onOpenIntegrations,
  onOpenReports,
  onOpenSettings,
  onOpenAudit,
  onSelectBoardProject,
  onBulkUpdateTasks,
  onUpdateTaskDueDate,
  onGoOverview,
  onSelectOrganization,
  onLogout,
  onUpdateProfile,
  onCreateTask,
  onLoadProjectMembers,
  onLoadTaskDetails,
  onUpdateTaskDetails,
  onCreateSubtask,
  onUpdateSubtaskStatus,
  onLoadTaskComments,
  onCreateTaskComment,
  onUpdateTaskComment,
  onDeleteTaskComment,
  onSetTaskCommentReaction,
  onRemoveTaskCommentReaction,
  onLoadTaskAttachments,
  onUploadTaskAttachment,
  onDownloadTaskAttachment,
  onDeleteTaskAttachment,
  onLoadMilestones,
  onCreateMilestone,
  onUpdateMilestone,
  onDeleteMilestone,
  onUpdateProject,
  onLoadProjectMemberships,
  onAddProjectMember,
  onUpdateProjectMember,
  onRemoveProjectMember,
  onLoadOrganizationDirectory,
  onUpdateOrganizationMember,
  onCreateOrganizationInvitation,
  onResendOrganizationInvitation,
  onRevokeOrganizationInvitation,
  onLoadTeams,
  onCreateTeam,
  onUpdateTeam,
  onDeleteTeam,
  onAddTeamMember,
  onRemoveTeamMember,
  onLoadAnalytics,
  onLoadNotifications,
  onLoadUnreadNotificationCount,
  onMarkNotificationRead,
  onMarkAllNotificationsRead,
  onLoadWorkflows,
  onCreateWorkflow,
  onUpdateWorkflow,
  onDeleteWorkflow,
  onRetryWorkflowExecution,
  onLoadIntegrations,
  onCreateWebhook,
  onUpdateWebhook,
  onDeleteWebhook,
  onTestWebhook,
  onRetryWebhookDelivery,
  onLoadExports,
  onLoadOrganizationSettings,
  onUpdateOrganizationSettings,
  onLoadAuditLogs,
  onCreateExport,
  onDownloadExport,
  onDeleteExport,
  onCreateProject,
  onUpdateTask,
}: {
  user: AuthUser;
  view: WorkspaceView;
  realtimeVersion: number;
  organizations: Organization[];
  organizationId: string;
  dashboard: DashboardData;
  projects: ProjectRecord[];
  boardTasks: BoardTask[];
  boardProjectId: string;
  calendarTasks: BoardTask[];
  calendarLoading: boolean;
  assignedTasks: AssignedTask[];
  taskSummary: MyTasksData["summary"];
  loading: boolean;
  projectsLoading: boolean;
  tasksLoading: boolean;
  boardLoading: boolean;
  canCreateProject: boolean;
  onOpenProjects: () => Promise<void>;
  onOpenTasks: () => Promise<void>;
  onOpenBoard: () => Promise<void>;
  onOpenTaskList: () => Promise<void>;
  onOpenCalendar: () => Promise<void>;
  onOpenMilestones: () => Promise<void>;
  onOpenMembers: () => Promise<void>;
  onOpenTeams: () => Promise<void>;
  onOpenAnalytics: () => Promise<void>;
  onOpenNotifications: () => Promise<void>;
  onOpenAutomations: () => Promise<void>;
  onOpenIntegrations: () => Promise<void>;
  onOpenReports: () => Promise<void>;
  onOpenSettings: () => Promise<void>;
  onOpenAudit: () => Promise<void>;
  onSelectBoardProject: (projectId: string) => Promise<void>;
  onBulkUpdateTasks: (
    tasks: { id: string; expectedVersion: number }[],
    status: string,
  ) => Promise<void>;
  onUpdateTaskDueDate: (
    task: DueDateUpdateTarget,
    dueDate: string | null,
  ) => Promise<void>;
  onGoOverview: () => void;
  onSelectOrganization: (organizationId: string) => void;
  onLogout: () => void;
  onUpdateProfile: (name: string) => Promise<void>;
  onCreateTask: (projectId: string, task: CreateTaskInput) => Promise<void>;
  onLoadProjectMembers: (projectId: string) => Promise<ProjectTaskMember[]>;
  onLoadTaskDetails: (task: TaskDetailTarget) => Promise<TaskDetail>;
  onUpdateTaskDetails: (task: TaskDetail, data: TaskEditInput) => Promise<void>;
  onCreateSubtask: (
    task: TaskDetail,
    data: CreateSubtaskInput,
  ) => Promise<void>;
  onUpdateSubtaskStatus: (
    task: TaskDetail,
    subtask: TaskSubtask,
    status: "TODO" | "DONE",
  ) => Promise<void>;
  onLoadTaskComments: (task: TaskDetailTarget) => Promise<TaskComment[]>;
  onCreateTaskComment: (
    task: TaskDetail,
    data: CreateTaskCommentInput,
  ) => Promise<void>;
  onUpdateTaskComment: (
    task: TaskDetail,
    commentId: string,
    body: string,
  ) => Promise<void>;
  onDeleteTaskComment: (task: TaskDetail, commentId: string) => Promise<void>;
  onSetTaskCommentReaction: (
    task: TaskDetail,
    commentId: string,
    emoji: string,
  ) => Promise<void>;
  onRemoveTaskCommentReaction: (
    task: TaskDetail,
    commentId: string,
    emoji: string,
  ) => Promise<void>;
  onLoadTaskAttachments: (task: TaskDetailTarget) => Promise<TaskAttachment[]>;
  onUploadTaskAttachment: (task: TaskDetail, file: File) => Promise<void>;
  onDownloadTaskAttachment: (
    task: TaskDetail,
    attachmentId: string,
    inline: boolean,
  ) => Promise<Blob>;
  onDeleteTaskAttachment: (
    task: TaskDetail,
    attachmentId: string,
  ) => Promise<void>;
  onLoadMilestones: (
    projectId: string,
  ) => Promise<{ milestones: Milestone[]; canUpdate: boolean }>;
  onCreateMilestone: (projectId: string, data: MilestoneInput) => Promise<void>;
  onUpdateMilestone: (
    milestone: Milestone,
    data: MilestoneInput,
  ) => Promise<void>;
  onDeleteMilestone: (milestone: Milestone) => Promise<void>;
  onUpdateProject: (
    project: ProjectRecord,
    data: ProjectUpdateInput,
  ) => Promise<void>;
  onLoadProjectMemberships: (projectId: string) => Promise<{
    memberships: ProjectMembershipRecord[];
    eligibleMembers: {
      id: string;
      name: string;
      email: string;
      role: string;
    }[];
    canManage: boolean;
  }>;
  onAddProjectMember: (
    projectId: string,
    userId: string,
    accessRole: string,
  ) => Promise<void>;
  onUpdateProjectMember: (
    projectId: string,
    userId: string,
    accessRole: string,
  ) => Promise<void>;
  onRemoveProjectMember: (projectId: string, userId: string) => Promise<void>;
  onLoadOrganizationDirectory: () => Promise<{
    members: OrganizationMember[];
    invitations: OrganizationInvitation[];
  }>;
  onUpdateOrganizationMember: (
    userId: string,
    data: { role?: string; status?: string },
  ) => Promise<void>;
  onCreateOrganizationInvitation: (data: {
    email: string;
    role: string;
  }) => Promise<{ token: string; acceptancePath: string }>;
  onResendOrganizationInvitation: (
    invitationId: string,
  ) => Promise<{ token: string; acceptancePath: string }>;
  onRevokeOrganizationInvitation: (invitationId: string) => Promise<void>;
  onLoadTeams: () => Promise<{
    teams: TeamRecord[];
    eligibleMembers: {
      id: string;
      name: string;
      email: string;
      role: string;
    }[];
    canManage: boolean;
  }>;
  onCreateTeam: (data: TeamInput) => Promise<void>;
  onUpdateTeam: (team: TeamRecord, data: TeamInput) => Promise<void>;
  onDeleteTeam: (team: TeamRecord) => Promise<void>;
  onAddTeamMember: (teamId: string, userId: string) => Promise<void>;
  onRemoveTeamMember: (teamId: string, userId: string) => Promise<void>;
  onLoadAnalytics: (rangeDays: number) => Promise<AnalyticsData>;
  onLoadNotifications: (unreadOnly: boolean) => Promise<NotificationRecord[]>;
  onLoadUnreadNotificationCount: () => Promise<number>;
  onMarkNotificationRead: (notificationId: string) => Promise<void>;
  onMarkAllNotificationsRead: () => Promise<void>;
  onLoadWorkflows: () => Promise<{
    workflows: WorkflowRuleRecord[];
    executions: WorkflowExecutionRecord[];
  }>;
  onCreateWorkflow: (data: {
    name: string;
    event: string;
    enabled?: boolean;
    conditions: Record<string, string>;
    actions: WorkflowActionInput[];
  }) => Promise<void>;
  onUpdateWorkflow: (
    workflow: WorkflowRuleRecord,
    data: {
      name: string;
      event: string;
      enabled?: boolean;
      conditions: Record<string, string>;
      actions: WorkflowActionInput[];
    },
  ) => Promise<void>;
  onDeleteWorkflow: (workflow: WorkflowRuleRecord) => Promise<void>;
  onRetryWorkflowExecution: (executionId: string) => Promise<void>;
  onLoadIntegrations: () => Promise<{
    webhooks: WebhookEndpointRecord[];
    deliveries: WebhookDeliveryRecord[];
  }>;
  onCreateWebhook: (data: {
    name: string;
    url: string;
    events: string[];
    enabled?: boolean;
  }) => Promise<{ webhook: WebhookEndpointRecord; secret: string }>;
  onUpdateWebhook: (
    webhook: WebhookEndpointRecord,
    data: { enabled: boolean },
  ) => Promise<void>;
  onDeleteWebhook: (webhook: WebhookEndpointRecord) => Promise<void>;
  onTestWebhook: (webhookId: string) => Promise<void>;
  onRetryWebhookDelivery: (deliveryId: string) => Promise<void>;
  onLoadExports: () => Promise<ExportJobRecord[]>;
  onLoadOrganizationSettings: () => Promise<OrganizationSettings>;
  onUpdateOrganizationSettings: (name: string) => Promise<OrganizationSettings>;
  onLoadAuditLogs: () => Promise<AuditLogRecord[]>;
  onCreateExport: (data: {
    type: string;
    format: string;
    filters: Record<string, string>;
  }) => Promise<void>;
  onDownloadExport: (exportId: string) => Promise<Blob>;
  onDeleteExport: (exportJob: ExportJobRecord) => Promise<void>;
  onCreateProject: (data: {
    name: string;
    description?: string;
    startDate?: string;
    dueDate?: string;
  }) => Promise<void>;
  onUpdateTask: (task: TaskUpdateTarget, status: string) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [onlyOverdue, setOnlyOverdue] = useState(false);
  const [showTaskForm, setShowTaskForm] = useState(false);
  const [profileDrawerOpen, setProfileDrawerOpen] = useState(false);
  const [profileTab, setProfileTab] = useState<"details" | "edit">("details");
  const [profileNameInput, setProfileNameInput] = useState(user.name);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState("");
  const [profileSuccess, setProfileSuccess] = useState("");
  const [taskDetailTarget, setTaskDetailTarget] =
    useState<TaskDetailTarget | null>(null);
  const [taskDetail, setTaskDetail] = useState<TaskDetail | null>(null);
  const [taskDetailLoading, setTaskDetailLoading] = useState(false);
  const [taskDetailError, setTaskDetailError] = useState("");
  const [taskDetailRetry, setTaskDetailRetry] = useState(0);
  const router = useRouter();
  const [taskDetailNotice, setTaskDetailNotice] = useState("");
  const [taskEditOpen, setTaskEditOpen] = useState(false);
  const [taskEditTitle, setTaskEditTitle] = useState("");
  const [taskEditDescription, setTaskEditDescription] = useState("");
  const [taskEditStatus, setTaskEditStatus] = useState("TODO");
  const [taskEditPriority, setTaskEditPriority] = useState("NORMAL");
  const [taskEditAssigneeId, setTaskEditAssigneeId] = useState("");
  const [taskEditStartDate, setTaskEditStartDate] = useState("");
  const [taskEditDueDate, setTaskEditDueDate] = useState("");
  const [taskEditMembers, setTaskEditMembers] = useState<ProjectTaskMember[]>(
    [],
  );
  const [taskEditMembersLoading, setTaskEditMembersLoading] = useState(false);
  const [taskEditMembersRetry, setTaskEditMembersRetry] = useState(0);
  const [taskEditMembersError, setTaskEditMembersError] = useState("");
  const [taskEditSubmitting, setTaskEditSubmitting] = useState(false);
  const [taskEditError, setTaskEditError] = useState("");
  const [subtaskFormOpen, setSubtaskFormOpen] = useState(false);
  const [subtaskTitle, setSubtaskTitle] = useState("");
  const [subtaskAssigneeId, setSubtaskAssigneeId] = useState("");
  const [subtaskMembers, setSubtaskMembers] = useState<ProjectTaskMember[]>([]);
  const [subtaskMembersLoading, setSubtaskMembersLoading] = useState(false);
  const [subtaskMembersRetry, setSubtaskMembersRetry] = useState(0);
  const [subtaskMembersError, setSubtaskMembersError] = useState("");
  const [subtaskSubmitting, setSubtaskSubmitting] = useState(false);
  const [subtaskError, setSubtaskError] = useState("");
  const [updatingSubtaskId, setUpdatingSubtaskId] = useState("");
  const [taskComments, setTaskComments] = useState<TaskComment[]>([]);
  const [taskCommentsLoading, setTaskCommentsLoading] = useState(false);
  const [taskCommentsError, setTaskCommentsError] = useState("");
  const [taskCommentRetry, setTaskCommentRetry] = useState(0);
  const [commentDraft, setCommentDraft] = useState("");
  const [commentSubmitting, setCommentSubmitting] = useState(false);
  const [commentError, setCommentError] = useState("");
  const [editingCommentId, setEditingCommentId] = useState("");
  const [editingCommentBody, setEditingCommentBody] = useState("");
  const [commentActionId, setCommentActionId] = useState("");
  const [commentMembers, setCommentMembers] = useState<ProjectTaskMember[]>([]);
  const [commentMembersLoading, setCommentMembersLoading] = useState(false);
  const [commentMembersRetry, setCommentMembersRetry] = useState(0);
  const [commentMembersError, setCommentMembersError] = useState("");
  const [commentMentionUserIds, setCommentMentionUserIds] = useState<string[]>(
    [],
  );
  const [replyingCommentId, setReplyingCommentId] = useState("");
  const [replyDraft, setReplyDraft] = useState("");
  const [replyMentionUserIds, setReplyMentionUserIds] = useState<string[]>([]);
  const [replySubmitting, setReplySubmitting] = useState(false);
  const [taskAttachments, setTaskAttachments] = useState<TaskAttachment[]>([]);
  const [taskAttachmentsLoading, setTaskAttachmentsLoading] = useState(false);
  const [taskAttachmentsError, setTaskAttachmentsError] = useState("");
  const [taskAttachmentRetry, setTaskAttachmentRetry] = useState(0);
  const [attachmentFile, setAttachmentFile] = useState<File | null>(null);
  const [attachmentSubmitting, setAttachmentSubmitting] = useState(false);
  const [attachmentError, setAttachmentError] = useState("");
  const [deletingAttachmentId, setDeletingAttachmentId] = useState("");
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [milestoneCanUpdate, setMilestoneCanUpdate] = useState(false);
  const [milestonesLoading, setMilestonesLoading] = useState(false);
  const [milestonesError, setMilestonesError] = useState("");
  const [milestoneRetry, setMilestoneRetry] = useState(0);
  const [milestoneNotice, setMilestoneNotice] = useState("");
  const [showMilestoneForm, setShowMilestoneForm] = useState(false);
  const [editingMilestone, setEditingMilestone] = useState<Milestone | null>(
    null,
  );
  const [milestoneName, setMilestoneName] = useState("");
  const [milestoneDescription, setMilestoneDescription] = useState("");
  const [milestoneStatus, setMilestoneStatus] = useState("NOT_STARTED");
  const [milestoneOwnerId, setMilestoneOwnerId] = useState("");
  const [milestoneStartDate, setMilestoneStartDate] = useState("");
  const [milestoneDueDate, setMilestoneDueDate] = useState("");
  const [milestoneMembers, setMilestoneMembers] = useState<ProjectTaskMember[]>(
    [],
  );
  const [milestoneMembersLoading, setMilestoneMembersLoading] = useState(false);
  const [milestoneMembersRetry, setMilestoneMembersRetry] = useState(0);
  const [milestoneMembersError, setMilestoneMembersError] = useState("");
  const [milestoneSubmitting, setMilestoneSubmitting] = useState(false);
  const [milestoneError, setMilestoneError] = useState("");
  const [deletingMilestoneId, setDeletingMilestoneId] = useState("");
  const [showProjectForm, setShowProjectForm] = useState(false);
  const [editingProject, setEditingProject] = useState<ProjectRecord | null>(
    null,
  );
  const [projectName, setProjectName] = useState("");
  const [projectDescription, setProjectDescription] = useState("");
  const [projectStatus, setProjectStatus] = useState("PLANNING");
  const [projectStartDate, setProjectStartDate] = useState("");
  const [projectDueDate, setProjectDueDate] = useState("");
  const [projectNotice, setProjectNotice] = useState("");
  const [membersProject, setMembersProject] = useState<ProjectRecord | null>(
    null,
  );
  const [projectMemberships, setProjectMemberships] = useState<
    ProjectMembershipRecord[]
  >([]);
  const [eligibleProjectMembers, setEligibleProjectMembers] = useState<
    { id: string; name: string; email: string; role: string }[]
  >([]);
  const [projectMembershipsCanManage, setProjectMembershipsCanManage] =
    useState(false);
  const [projectMembershipsLoading, setProjectMembershipsLoading] =
    useState(false);
  const [projectMembershipsError, setProjectMembershipsError] = useState("");
  const [addMemberUserId, setAddMemberUserId] = useState("");
  const [addMemberRole, setAddMemberRole] = useState("CONTRIBUTOR");
  const [memberActionUserId, setMemberActionUserId] = useState("");
  const [memberError, setMemberError] = useState("");
  const [memberNotice, setMemberNotice] = useState("");
  const [organizationMembers, setOrganizationMembers] = useState<
    OrganizationMember[]
  >([]);
  const [organizationInvitations, setOrganizationInvitations] = useState<
    OrganizationInvitation[]
  >([]);
  const [organizationDirectoryLoading, setOrganizationDirectoryLoading] =
    useState(false);
  const [organizationDirectoryError, setOrganizationDirectoryError] =
    useState("");
  const [organizationRetry, setOrganizationRetry] = useState(0);
  const [organizationNotice, setOrganizationNotice] = useState("");
  const [organizationError, setOrganizationError] = useState("");
  const [showInviteForm, setShowInviteForm] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("TEAM_MEMBER");
  const [inviteSubmitting, setInviteSubmitting] = useState(false);
  const [lastInviteLink, setLastInviteLink] = useState("");
  const [inviteLinkCopied, setInviteLinkCopied] = useState(false);
  const [organizationActionId, setOrganizationActionId] = useState("");
  const [teams, setTeams] = useState<TeamRecord[]>([]);
  const [eligibleTeamMembers, setEligibleTeamMembers] = useState<
    { id: string; name: string; email: string; role: string }[]
  >([]);
  const [teamsCanManage, setTeamsCanManage] = useState(false);
  const [teamsLoading, setTeamsLoading] = useState(false);
  const [teamsError, setTeamsError] = useState("");
  const [teamsRetry, setTeamsRetry] = useState(0);
  const [orgSettings, setOrgSettings] = useState<OrganizationSettings | null>(
    null,
  );
  const [orgSettingsLoading, setOrgSettingsLoading] = useState(false);
  const [orgSettingsError, setOrgSettingsError] = useState("");
  const [orgSettingsRetry, setOrgSettingsRetry] = useState(0);
  const [orgSettingsName, setOrgSettingsName] = useState("");
  const [orgSettingsSaving, setOrgSettingsSaving] = useState(false);
  const [orgSettingsNotice, setOrgSettingsNotice] = useState("");
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState("");
  const [auditRetry, setAuditRetry] = useState(0);
  const [selectedTeamId, setSelectedTeamId] = useState("");
  const [showTeamForm, setShowTeamForm] = useState(false);
  const [editingTeam, setEditingTeam] = useState<TeamRecord | null>(null);
  const [teamName, setTeamName] = useState("");
  const [teamDescription, setTeamDescription] = useState("");
  const [teamLeadUserId, setTeamLeadUserId] = useState("");
  const [teamMemberUserIds, setTeamMemberUserIds] = useState<string[]>([]);
  const [teamSubmitting, setTeamSubmitting] = useState(false);
  const [teamError, setTeamError] = useState("");
  const [teamNotice, setTeamNotice] = useState("");
  const [deletingTeamId, setDeletingTeamId] = useState("");
  const [teamActionUserId, setTeamActionUserId] = useState("");
  const [addTeamMemberUserId, setAddTeamMemberUserId] = useState("");
  const [analyticsData, setAnalyticsData] = useState<AnalyticsData | null>(
    null,
  );
  const [analyticsRangeDays, setAnalyticsRangeDays] = useState(30);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsError, setAnalyticsError] = useState("");
  const [analyticsRetry, setAnalyticsRetry] = useState(0);
  const [workflows, setWorkflows] = useState<WorkflowRuleRecord[]>([]);
  const [workflowExecutions, setWorkflowExecutions] = useState<
    WorkflowExecutionRecord[]
  >([]);
  const [workflowsLoading, setWorkflowsLoading] = useState(false);
  const [workflowsError, setWorkflowsError] = useState("");
  const [workflowsRetry, setWorkflowsRetry] = useState(0);
  const [workflowNotice, setWorkflowNotice] = useState("");
  const [workflowError, setWorkflowError] = useState("");
  const [selectedExecutionId, setSelectedExecutionId] = useState("");
  const [showWorkflowForm, setShowWorkflowForm] = useState(false);
  const [editingWorkflow, setEditingWorkflow] =
    useState<WorkflowRuleRecord | null>(null);
  const [workflowName, setWorkflowName] = useState("");
  const [workflowEvent, setWorkflowEvent] = useState("TASK_CREATED");
  const [workflowEnabled, setWorkflowEnabled] = useState(true);
  const [workflowConditionProjectId, setWorkflowConditionProjectId] =
    useState("");
  const [workflowConditionPriority, setWorkflowConditionPriority] =
    useState("");
  const [workflowConditionAssigneeId, setWorkflowConditionAssigneeId] =
    useState("");
  const [workflowConditionFromStatus, setWorkflowConditionFromStatus] =
    useState("");
  const [workflowConditionToStatus, setWorkflowConditionToStatus] =
    useState("");
  const [workflowActions, setWorkflowActions] = useState<WorkflowActionInput[]>(
    [{ type: "NOTIFY_USER", userId: "" }],
  );
  const [workflowMembers, setWorkflowMembers] = useState<OrganizationMember[]>(
    [],
  );
  const [workflowMembersLoading, setWorkflowMembersLoading] = useState(false);
  const [workflowSubmitting, setWorkflowSubmitting] = useState(false);
  const [workflowActionId, setWorkflowActionId] = useState("");
  const [webhooks, setWebhooks] = useState<WebhookEndpointRecord[]>([]);
  const [webhookDeliveries, setWebhookDeliveries] = useState<
    WebhookDeliveryRecord[]
  >([]);
  const [integrationsLoading, setIntegrationsLoading] = useState(false);
  const [integrationsError, setIntegrationsError] = useState("");
  const [integrationsRetry, setIntegrationsRetry] = useState(0);
  const [integrationNotice, setIntegrationNotice] = useState("");
  const [integrationError, setIntegrationError] = useState("");
  const [showWebhookForm, setShowWebhookForm] = useState(false);
  const [webhookName, setWebhookName] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookEvents, setWebhookEvents] = useState<string[]>([
    "TASK_CREATED",
  ]);
  const [webhookEnabled, setWebhookEnabled] = useState(true);
  const [webhookSubmitting, setWebhookSubmitting] = useState(false);
  const [webhookActionId, setWebhookActionId] = useState("");
  const [lastWebhookSecret, setLastWebhookSecret] = useState("");
  const [webhookSecretCopied, setWebhookSecretCopied] = useState(false);
  const [exportJobs, setExportJobs] = useState<ExportJobRecord[]>([]);
  const [exportsLoading, setExportsLoading] = useState(false);
  const [exportsError, setExportsError] = useState("");
  const [exportsRetry, setExportsRetry] = useState(0);
  const [exportNotice, setExportNotice] = useState("");
  const [exportError, setExportError] = useState("");
  const [showExportForm, setShowExportForm] = useState(false);
  const [exportType, setExportType] = useState("TASKS");
  const [exportFormat, setExportFormat] = useState("CSV");
  const [exportProjectId, setExportProjectId] = useState("");
  const [exportStatus, setExportStatus] = useState("");
  const [exportDateFrom, setExportDateFrom] = useState("");
  const [exportDateTo, setExportDateTo] = useState("");
  const [exportSubmitting, setExportSubmitting] = useState(false);
  const [exportActionId, setExportActionId] = useState("");
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [notificationsLoading, setNotificationsLoading] = useState(false);
  const [notificationsError, setNotificationsError] = useState("");
  const [notificationsRetry, setNotificationsRetry] = useState(0);
  const [notificationsUnreadOnly, setNotificationsUnreadOnly] = useState(false);
  const [notificationActionId, setNotificationActionId] = useState("");
  const [unreadNotificationCount, setUnreadNotificationCount] = useState(0);
  const [projectStatusFilter, setProjectStatusFilter] = useState("ALL");
  const [taskListFilter, setTaskListFilter] = useState("ALL");
  const [boardPriorityFilter, setBoardPriorityFilter] = useState("ALL");
  const [taskTableStatusFilter, setTaskTableStatusFilter] = useState("ALL");
  const [taskTablePriorityFilter, setTaskTablePriorityFilter] = useState("ALL");
  const [taskTableSort, setTaskTableSort] = useState<{
    field: TaskListSortField;
    direction: "asc" | "desc";
  }>({ field: "dueDate", direction: "asc" });
  const [taskTablePage, setTaskTablePage] = useState(1);
  const [taskTablePageSize, setTaskTablePageSize] = useState(10);
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);
  const [bulkTaskStatus, setBulkTaskStatus] = useState("IN_PROGRESS");
  const [bulkUpdating, setBulkUpdating] = useState(false);
  const [calendarDate, setCalendarDate] = useState(() => {
    const now = new Date();
    return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  });
  const [calendarMode, setCalendarMode] = useState<"month" | "week">("month");
  const [calendarProjectFilter, setCalendarProjectFilter] = useState("ALL");
  const [calendarPriorityFilter, setCalendarPriorityFilter] = useState("ALL");

  useEffect(() => {
    setCalendarProjectFilter("ALL");
  }, [organizationId]);
  const [projectSubmitting, setProjectSubmitting] = useState(false);
  const [projectError, setProjectError] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDescription, setTaskDescription] = useState("");
  const [taskProjectId, setTaskProjectId] = useState(
    dashboard.projectProgress[0]?.id ?? "",
  );
  const [taskAssigneeId, setTaskAssigneeId] = useState("");
  const [taskMembers, setTaskMembers] = useState<ProjectTaskMember[]>([]);
  const [taskMembersLoading, setTaskMembersLoading] = useState(false);
  const [taskMembersError, setTaskMembersError] = useState("");
  const [taskPriority, setTaskPriority] = useState("NORMAL");
  const [taskStatus, setTaskStatus] = useState("TODO");
  const [taskStartDate, setTaskStartDate] = useState("");
  const [taskDueDate, setTaskDueDate] = useState("");
  const [taskSubmitting, setTaskSubmitting] = useState(false);
  const [taskError, setTaskError] = useState("");

  useEffect(() => {
    if (!showTaskForm || !taskProjectId) {
      setTaskMembers([]);
      return;
    }
    let current = true;
    setTaskMembersLoading(true);
    setTaskMembersError("");
    setTaskAssigneeId("");
    onLoadProjectMembers(taskProjectId)
      .then((members) => {
        if (current) setTaskMembers(members);
      })
      .catch((cause: unknown) => {
        if (current) {
          setTaskMembers([]);
          setTaskMembersError(
            cause instanceof Error
              ? cause.message
              : "Project members could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setTaskMembersLoading(false);
      });
    return () => {
      current = false;
    };
  }, [onLoadProjectMembers, showTaskForm, taskProjectId]);

  useEffect(() => {
    if (!taskDetailTarget) {
      setTaskDetail(null);
      setTaskDetailError("");
      setTaskEditOpen(false);
      setSubtaskFormOpen(false);
      setSubtaskTitle("");
      setSubtaskAssigneeId("");
      setSubtaskError("");
      setCommentDraft("");
      setCommentError("");
      setEditingCommentId("");
      setEditingCommentBody("");
      setCommentMentionUserIds([]);
      setReplyingCommentId("");
      setReplyDraft("");
      setReplyMentionUserIds([]);
      setAttachmentFile(null);
      setAttachmentError("");
      return;
    }
    setTaskEditOpen(false);
    setSubtaskFormOpen(false);
    setSubtaskTitle("");
    setSubtaskAssigneeId("");
    setSubtaskError("");
    setCommentDraft("");
    setCommentError("");
    setEditingCommentId("");
    setEditingCommentBody("");
    setCommentMentionUserIds([]);
    setReplyingCommentId("");
    setReplyDraft("");
    setReplyMentionUserIds([]);
    setAttachmentFile(null);
    setAttachmentError("");
    let current = true;
    setTaskDetail(null);
    setTaskDetailError("");
    setTaskDetailLoading(true);
    onLoadTaskDetails(taskDetailTarget)
      .then((detail) => {
        if (current) setTaskDetail(detail);
      })
      .catch((cause: unknown) => {
        if (current) {
          setTaskDetailError(
            cause instanceof Error
              ? cause.message
              : "Task details could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setTaskDetailLoading(false);
      });
    return () => {
      current = false;
    };
  }, [onLoadTaskDetails, taskDetailRetry, taskDetailTarget]);

  useEffect(() => {
    if (!taskEditOpen || !taskDetailTarget) {
      setTaskEditMembers([]);
      setTaskEditMembersError("");
      return;
    }
    let current = true;
    setTaskEditMembersLoading(true);
    setTaskEditMembersError("");
    onLoadProjectMembers(taskDetailTarget.project.id)
      .then((members) => {
        if (current) setTaskEditMembers(members);
      })
      .catch((cause: unknown) => {
        if (current) {
          setTaskEditMembers([]);
          setTaskEditMembersError(
            cause instanceof Error
              ? cause.message
              : "Project members could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setTaskEditMembersLoading(false);
      });
    return () => {
      current = false;
    };
  }, [
    onLoadProjectMembers,
    taskDetailTarget,
    taskEditMembersRetry,
    taskEditOpen,
  ]);
  useEffect(() => {
    if (!subtaskFormOpen || !taskDetailTarget) {
      setSubtaskMembers([]);
      setSubtaskMembersError("");
      return;
    }
    let current = true;
    setSubtaskMembersLoading(true);
    setSubtaskMembersError("");
    onLoadProjectMembers(taskDetailTarget.project.id)
      .then((members) => {
        if (current) setSubtaskMembers(members);
      })
      .catch((cause: unknown) => {
        if (current) {
          setSubtaskMembers([]);
          setSubtaskMembersError(
            cause instanceof Error
              ? cause.message
              : "Project members could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setSubtaskMembersLoading(false);
      });
    return () => {
      current = false;
    };
  }, [
    onLoadProjectMembers,
    subtaskFormOpen,
    subtaskMembersRetry,
    taskDetailTarget,
  ]);
  useEffect(() => {
    if (!taskDetailTarget) {
      setTaskComments([]);
      setTaskCommentsError("");
      return;
    }
    let current = true;
    setTaskComments([]);
    setTaskCommentsError("");
    setTaskCommentsLoading(true);
    onLoadTaskComments(taskDetailTarget)
      .then((comments) => {
        if (current) setTaskComments(comments);
      })
      .catch((cause: unknown) => {
        if (current) {
          setTaskComments([]);
          setTaskCommentsError(
            cause instanceof Error
              ? cause.message
              : "Comments could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setTaskCommentsLoading(false);
      });
    return () => {
      current = false;
    };
  }, [onLoadTaskComments, realtimeVersion, taskCommentRetry, taskDetailTarget]);
  useEffect(() => {
    if (!taskDetailTarget || !taskDetail?.canUpdate) {
      setCommentMembers([]);
      setCommentMembersError("");
      return;
    }
    let current = true;
    setCommentMembersLoading(true);
    setCommentMembersError("");
    onLoadProjectMembers(taskDetailTarget.project.id)
      .then((members) => {
        if (current) setCommentMembers(members);
      })
      .catch((cause: unknown) => {
        if (current) {
          setCommentMembers([]);
          setCommentMembersError(
            cause instanceof Error
              ? cause.message
              : "Project members could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setCommentMembersLoading(false);
      });
    return () => {
      current = false;
    };
  }, [
    commentMembersRetry,
    onLoadProjectMembers,
    taskDetail?.canUpdate,
    taskDetailTarget,
  ]);
  useEffect(() => {
    if (!taskDetailTarget) {
      setTaskAttachments([]);
      setTaskAttachmentsError("");
      return;
    }
    let current = true;
    setTaskAttachments([]);
    setTaskAttachmentsError("");
    setTaskAttachmentsLoading(true);
    onLoadTaskAttachments(taskDetailTarget)
      .then((attachments) => {
        if (current) setTaskAttachments(attachments);
      })
      .catch((cause: unknown) => {
        if (current) {
          setTaskAttachments([]);
          setTaskAttachmentsError(
            cause instanceof Error
              ? cause.message
              : "Attachments could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setTaskAttachmentsLoading(false);
      });
    return () => {
      current = false;
    };
  }, [onLoadTaskAttachments, taskAttachmentRetry, taskDetailTarget]);
  useEffect(() => {
    if (view !== "milestones" || !boardProjectId) {
      setMilestones([]);
      setMilestoneCanUpdate(false);
      setMilestonesError("");
      return;
    }
    let current = true;
    setMilestones([]);
    setMilestoneCanUpdate(false);
    setMilestonesError("");
    setMilestoneNotice("");
    setMilestonesLoading(true);
    onLoadMilestones(boardProjectId)
      .then((response) => {
        if (current) {
          setMilestones(response.milestones);
          setMilestoneCanUpdate(response.canUpdate);
        }
      })
      .catch((cause: unknown) => {
        if (current) {
          setMilestones([]);
          setMilestoneCanUpdate(false);
          setMilestonesError(
            cause instanceof Error
              ? cause.message
              : "Milestones could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setMilestonesLoading(false);
      });
    return () => {
      current = false;
    };
  }, [boardProjectId, milestoneRetry, onLoadMilestones, realtimeVersion, view]);

  useEffect(() => {
    if (!showMilestoneForm || !boardProjectId) {
      setMilestoneMembers([]);
      setMilestoneMembersError("");
      return;
    }
    let current = true;
    setMilestoneMembersLoading(true);
    setMilestoneMembersError("");
    onLoadProjectMembers(boardProjectId)
      .then((members) => {
        if (current) setMilestoneMembers(members);
      })
      .catch((cause: unknown) => {
        if (current) {
          setMilestoneMembers([]);
          setMilestoneMembersError(
            cause instanceof Error
              ? cause.message
              : "Project members could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setMilestoneMembersLoading(false);
      });
    return () => {
      current = false;
    };
  }, [
    boardProjectId,
    milestoneMembersRetry,
    onLoadProjectMembers,
    showMilestoneForm,
  ]);

  useEffect(() => {
    if (view !== "members") {
      setOrganizationMembers([]);
      setOrganizationInvitations([]);
      setOrganizationDirectoryError("");
      return;
    }
    let current = true;
    setOrganizationMembers([]);
    setOrganizationInvitations([]);
    setOrganizationDirectoryError("");
    setOrganizationNotice("");
    setOrganizationDirectoryLoading(true);
    onLoadOrganizationDirectory()
      .then((response) => {
        if (current) {
          setOrganizationMembers(response.members);
          setOrganizationInvitations(response.invitations);
        }
      })
      .catch((cause: unknown) => {
        if (current) {
          setOrganizationMembers([]);
          setOrganizationInvitations([]);
          setOrganizationDirectoryError(
            cause instanceof Error
              ? cause.message
              : "Organization members could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setOrganizationDirectoryLoading(false);
      });
    return () => {
      current = false;
    };
  }, [onLoadOrganizationDirectory, organizationRetry, view]);

  useEffect(() => {
    if (view !== "teams") {
      setTeams([]);
      setEligibleTeamMembers([]);
      setTeamsCanManage(false);
      setTeamsError("");
      return;
    }
    let current = true;
    setTeams([]);
    setEligibleTeamMembers([]);
    setTeamsCanManage(false);
    setTeamsError("");
    setTeamNotice("");
    setTeamsLoading(true);
    onLoadTeams()
      .then((response) => {
        if (current) {
          setTeams(response.teams);
          setEligibleTeamMembers(response.eligibleMembers);
          setTeamsCanManage(response.canManage);
          setSelectedTeamId((selected) =>
            response.teams.some((team) => team.id === selected)
              ? selected
              : (response.teams[0]?.id ?? ""),
          );
        }
      })
      .catch((cause: unknown) => {
        if (current) {
          setTeams([]);
          setEligibleTeamMembers([]);
          setTeamsCanManage(false);
          setTeamsError(
            cause instanceof Error
              ? cause.message
              : "Teams could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setTeamsLoading(false);
      });
    return () => {
      current = false;
    };
  }, [onLoadTeams, teamsRetry, view]);

  useEffect(() => {
    if (view !== "settings") {
      setOrgSettings(null);
      setOrgSettingsError("");
      return;
    }
    let current = true;
    setOrgSettings(null);
    setOrgSettingsError("");
    setOrgSettingsNotice("");
    setOrgSettingsLoading(true);
    onLoadOrganizationSettings()
      .then((settings) => {
        if (current) {
          setOrgSettings(settings);
          setOrgSettingsName(settings.organization.name);
        }
      })
      .catch((cause: unknown) => {
        if (current) {
          setOrgSettings(null);
          setOrgSettingsError(
            cause instanceof Error
              ? cause.message
              : "Organization settings could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setOrgSettingsLoading(false);
      });
    return () => {
      current = false;
    };
  }, [onLoadOrganizationSettings, orgSettingsRetry, view]);

  useEffect(() => {
    if (view !== "audit") {
      setAuditLogs([]);
      setAuditError("");
      return;
    }
    let current = true;
    setAuditLogs([]);
    setAuditError("");
    setAuditLoading(true);
    onLoadAuditLogs()
      .then((logs) => {
        if (current) setAuditLogs(logs);
      })
      .catch((cause: unknown) => {
        if (current) {
          setAuditLogs([]);
          setAuditError(
            cause instanceof Error
              ? cause.message
              : "Audit log could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setAuditLoading(false);
      });
    return () => {
      current = false;
    };
  }, [auditRetry, onLoadAuditLogs, view]);

  useEffect(() => {
    if (view !== "analytics") {
      setAnalyticsData(null);
      setAnalyticsError("");
      return;
    }
    let current = true;
    setAnalyticsData(null);
    setAnalyticsError("");
    setAnalyticsLoading(true);
    onLoadAnalytics(analyticsRangeDays)
      .then((data) => {
        if (current) setAnalyticsData(data);
      })
      .catch((cause: unknown) => {
        if (current) {
          setAnalyticsData(null);
          setAnalyticsError(
            cause instanceof Error
              ? cause.message
              : "Analytics could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setAnalyticsLoading(false);
      });
    return () => {
      current = false;
    };
  }, [analyticsRangeDays, analyticsRetry, onLoadAnalytics, view]);

  useEffect(() => {
    let current = true;
    onLoadUnreadNotificationCount()
      .then((count) => {
        if (current) setUnreadNotificationCount(count);
      })
      .catch(() => {
        if (current) setUnreadNotificationCount(0);
      });
    return () => {
      current = false;
    };
  }, [onLoadUnreadNotificationCount, organizationId, realtimeVersion]);

  useEffect(() => {
    if (view !== "notifications") {
      setNotifications([]);
      setNotificationsError("");
      return;
    }
    let current = true;
    setNotifications([]);
    setNotificationsError("");
    setNotificationsLoading(true);
    onLoadNotifications(notificationsUnreadOnly)
      .then((items) => {
        if (current) setNotifications(items);
      })
      .catch((cause: unknown) => {
        if (current) {
          setNotifications([]);
          setNotificationsError(
            cause instanceof Error
              ? cause.message
              : "Notifications could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setNotificationsLoading(false);
      });
    return () => {
      current = false;
    };
  }, [
    notificationsRetry,
    notificationsUnreadOnly,
    onLoadNotifications,
    realtimeVersion,
    view,
  ]);

  useEffect(() => {
    if (view !== "automations") {
      setWorkflows([]);
      setWorkflowExecutions([]);
      setWorkflowsError("");
      return;
    }
    let current = true;
    setWorkflows([]);
    setWorkflowExecutions([]);
    setWorkflowsError("");
    setWorkflowNotice("");
    setWorkflowsLoading(true);
    onLoadWorkflows()
      .then((response) => {
        if (current) {
          setWorkflows(response.workflows);
          setWorkflowExecutions(response.executions);
          setSelectedExecutionId(response.executions[0]?.id ?? "");
        }
      })
      .catch((cause: unknown) => {
        if (current) {
          setWorkflows([]);
          setWorkflowExecutions([]);
          setWorkflowsError(
            cause instanceof Error
              ? cause.message
              : "Automations could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setWorkflowsLoading(false);
      });
    return () => {
      current = false;
    };
  }, [onLoadWorkflows, view, workflowsRetry]);

  useEffect(() => {
    if (!showWorkflowForm) return;
    let current = true;
    setWorkflowMembersLoading(true);
    onLoadOrganizationDirectory()
      .then((response) => {
        if (current) setWorkflowMembers(response.members);
      })
      .catch(() => {
        if (current) setWorkflowMembers([]);
      })
      .finally(() => {
        if (current) setWorkflowMembersLoading(false);
      });
    return () => {
      current = false;
    };
  }, [onLoadOrganizationDirectory, showWorkflowForm]);

  useEffect(() => {
    if (view !== "integrations") {
      setWebhooks([]);
      setWebhookDeliveries([]);
      setIntegrationsError("");
      return;
    }
    let current = true;
    setWebhooks([]);
    setWebhookDeliveries([]);
    setIntegrationsError("");
    setIntegrationNotice("");
    setIntegrationsLoading(true);
    onLoadIntegrations()
      .then((response) => {
        if (current) {
          setWebhooks(response.webhooks);
          setWebhookDeliveries(response.deliveries);
        }
      })
      .catch((cause: unknown) => {
        if (current) {
          setWebhooks([]);
          setWebhookDeliveries([]);
          setIntegrationsError(
            cause instanceof Error
              ? cause.message
              : "Integrations could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setIntegrationsLoading(false);
      });
    return () => {
      current = false;
    };
  }, [integrationsRetry, onLoadIntegrations, realtimeVersion, view]);

  useEffect(() => {
    if (view !== "reports") {
      setExportJobs([]);
      setExportsError("");
      return;
    }
    let current = true;
    setExportJobs([]);
    setExportsError("");
    setExportNotice("");
    setExportsLoading(true);
    onLoadExports()
      .then((jobs) => {
        if (current) setExportJobs(jobs);
      })
      .catch((cause: unknown) => {
        if (current) {
          setExportJobs([]);
          setExportsError(
            cause instanceof Error
              ? cause.message
              : "Exports could not be loaded.",
          );
        }
      })
      .finally(() => {
        if (current) setExportsLoading(false);
      });
    return () => {
      current = false;
    };
  }, [exportsRetry, onLoadExports, realtimeVersion, view]);

  useEffect(() => {
    if (view !== "reports") return;
    const hasPending = exportJobs.some(
      (job) => job.status === "PENDING" || job.status === "PROCESSING",
    );
    if (!hasPending) return;
    const timer = window.setInterval(() => {
      void reloadExports().catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [exportJobs, view]);

  useEffect(() => {
    setTaskDetailNotice("");
  }, [taskDetailTarget?.id]);
  const role =
    organizations.find((organization) => organization.id === organizationId)
      ?.role ?? "TEAM_MEMBER";
  const selectedTeam =
    teams.find((team) => team.id === selectedTeamId) ?? teams[0] ?? null;
  const selectedWorkflowExecution =
    workflowExecutions.find(
      (execution) => execution.id === selectedExecutionId,
    ) ??
    workflowExecutions[0] ??
    null;
  const workflowsCanManage = role === "OWNER" || role === "PROJECT_MANAGER";
  const canViewAudit = role === "OWNER" || role === "AUDITOR";
  const teamLeadOptions = (() => {
    const byId = new Map<string, { id: string; name: string; email: string }>();
    for (const member of eligibleTeamMembers) byId.set(member.id, member);
    for (const team of teams) {
      for (const membership of team.members)
        byId.set(membership.userId, membership.user);
      if (team.lead) byId.set(team.lead.id, team.lead);
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  })();
  const today = new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(new Date());

  const filteredTasks = useMemo(() => {
    let tasks = dashboard.recentTasks;
    if (onlyOverdue) {
      const now = new Date();
      tasks = tasks.filter(
        (task) =>
          task.status !== "DONE" &&
          task.dueDate &&
          new Date(task.dueDate) < now,
      );
    }
    const normalizedQuery = query.trim().toLowerCase();
    if (normalizedQuery) {
      tasks = tasks.filter((task) =>
        `${task.title} ${task.project.name} ${task.assignee?.name ?? ""}`
          .toLowerCase()
          .includes(normalizedQuery),
      );
    }
    return tasks;
  }, [dashboard.recentTasks, onlyOverdue, query]);

  const filteredDashboardProjects = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return dashboard.recentProjects.filter(
      (project) =>
        !normalizedQuery ||
        `${project.name} ${project.ownerName}`
          .toLowerCase()
          .includes(normalizedQuery),
    );
  }, [dashboard.recentProjects, query]);

  const filteredProjects = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return projects.filter(
      (project) =>
        (projectStatusFilter === "ALL" ||
          project.status === projectStatusFilter) &&
        (!normalizedQuery ||
          `${project.name} ${project.ownerName} ${project.description ?? ""}`
            .toLowerCase()
            .includes(normalizedQuery)),
    );
  }, [projects, projectStatusFilter, query]);

  const filteredAssignedTasks = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return assignedTasks.filter((task) => {
      const queryMatches =
        !normalizedQuery ||
        `${task.title} ${task.project.name}`
          .toLowerCase()
          .includes(normalizedQuery);
      if (!queryMatches) return false;
      if (taskListFilter === "OVERDUE")
        return isOverdue(task.dueDate) && task.status !== "DONE";
      if (taskListFilter === "DUE_TODAY")
        return isDueToday(task.dueDate) && task.status !== "DONE";
      if (taskListFilter === "UPCOMING")
        return isUpcoming(task.dueDate) && task.status !== "DONE";
      if (taskListFilter === "IN_PROGRESS")
        return ["IN_PROGRESS", "IN_REVIEW", "BLOCKED"].includes(task.status);
      if (taskListFilter === "COMPLETED") return task.status === "DONE";
      if (taskListFilter === "TODO") return task.status === "TODO";
      return true;
    });
  }, [assignedTasks, query, taskListFilter]);

  const filteredBoardTasks = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return boardTasks.filter(
      (task) =>
        (boardPriorityFilter === "ALL" ||
          task.priority === boardPriorityFilter) &&
        (!normalizedQuery ||
          `${task.title} ${task.description ?? ""} ${task.assignee?.name ?? ""}`
            .toLowerCase()
            .includes(normalizedQuery)),
    );
  }, [boardPriorityFilter, boardTasks, query]);

  const filteredTaskTableRows = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const rows = boardTasks.filter(
      (task) =>
        (taskTableStatusFilter === "ALL" ||
          task.status === taskTableStatusFilter) &&
        (taskTablePriorityFilter === "ALL" ||
          task.priority === taskTablePriorityFilter) &&
        (!normalizedQuery ||
          `${task.title} ${task.description ?? ""} ${task.assignee?.name ?? ""}`
            .toLowerCase()
            .includes(normalizedQuery)),
    );
    const priorityOrder: Record<string, number> = {
      LOW: 1,
      NORMAL: 2,
      HIGH: 3,
      URGENT: 4,
    };
    rows.sort((left, right) => {
      let comparison = 0;
      switch (taskTableSort.field) {
        case "title":
          comparison = left.title.localeCompare(right.title);
          break;
        case "assignee":
          comparison = (left.assignee?.name ?? "Unassigned").localeCompare(
            right.assignee?.name ?? "Unassigned",
          );
          break;
        case "dueDate":
          comparison = (left.dueDate ?? "9999").localeCompare(
            right.dueDate ?? "9999",
          );
          break;
        case "priority":
          comparison =
            priorityOrder[left.priority] - priorityOrder[right.priority];
          break;
        case "status":
          comparison = statusLabel(left.status).localeCompare(
            statusLabel(right.status),
          );
          break;
      }
      return taskTableSort.direction === "asc" ? comparison : -comparison;
    });
    return rows;
  }, [
    boardTasks,
    query,
    taskTablePriorityFilter,
    taskTableSort,
    taskTableStatusFilter,
  ]);
  const taskTablePageCount = Math.max(
    1,
    Math.ceil(filteredTaskTableRows.length / taskTablePageSize),
  );
  const displayedTaskPage = Math.min(taskTablePage, taskTablePageCount);
  const paginatedTaskRows = filteredTaskTableRows.slice(
    (displayedTaskPage - 1) * taskTablePageSize,
    displayedTaskPage * taskTablePageSize,
  );
  const selectablePageRows = paginatedTaskRows.filter((task) => task.canUpdate);
  const selectedRows = boardTasks.filter((task) =>
    selectedTaskIds.includes(task.id),
  );

  const visibleCalendarTasks = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return calendarTasks.filter(
      (task) =>
        (calendarProjectFilter === "ALL" ||
          task.project.id === calendarProjectFilter) &&
        (calendarPriorityFilter === "ALL" ||
          task.priority === calendarPriorityFilter) &&
        (!normalizedQuery ||
          `${task.title} ${task.project.name} ${task.assignee?.name ?? ""}`
            .toLowerCase()
            .includes(normalizedQuery)),
    );
  }, [calendarPriorityFilter, calendarProjectFilter, calendarTasks, query]);
  const calendarDays = useMemo(
    () => buildCalendarDays(calendarDate, calendarMode),
    [calendarDate, calendarMode],
  );
  const calendarTasksByDate = useMemo(
    () =>
      visibleCalendarTasks.reduce<Record<string, BoardTask[]>>(
        (byDate, task) => {
          if (!task.dueDate) return byDate;
          const key = task.dueDate.slice(0, 10);
          (byDate[key] ??= []).push(task);
          return byDate;
        },
        {},
      ),
    [visibleCalendarTasks],
  );
  const undatedCalendarTasks = visibleCalendarTasks.filter(
    (task) => task.dueDate === null,
  );
  const calendarHeading =
    calendarMode === "month"
      ? new Intl.DateTimeFormat(undefined, {
          month: "long",
          year: "numeric",
          timeZone: "UTC",
        }).format(calendarDate)
      : `${dateLabel(calendarDateKey(calendarDays[0]), "")} – ${dateLabel(calendarDateKey(calendarDays[6]), "")}`;

  const projectCounts = useMemo(
    () => ({
      active: projects.filter((project) => project.status === "ACTIVE").length,
      planning: projects.filter((project) => project.status === "PLANNING")
        .length,
      completed: projects.filter((project) => project.status === "COMPLETED")
        .length,
    }),
    [projects],
  );

  const completedCount =
    dashboard.taskDistribution.find((item) => item.status === "DONE")?.count ??
    0;
  const inProgressCount = dashboard.taskDistribution
    .filter((item) =>
      ["IN_PROGRESS", "IN_REVIEW", "BLOCKED"].includes(item.status),
    )
    .reduce((sum, item) => sum + item.count, 0);
  const todoCount =
    dashboard.taskDistribution.find((item) => item.status === "TODO")?.count ??
    0;
  const total = Math.max(dashboard.summary.totalTasks, 1);
  const completedStop = (completedCount / total) * 100;
  const inProgressStop = completedStop + (inProgressCount / total) * 100;
  const todoStop = inProgressStop + (todoCount / total) * 100;
  const chartStyle = {
    background: `conic-gradient(#10b981 0% ${completedStop}%, #1769ff ${completedStop}% ${inProgressStop}%, #f59e0b ${inProgressStop}% ${todoStop}%, #8b5cf6 ${todoStop}% 100%)`,
  };

  const nowDate = new Date();
  const miniCalYear = nowDate.getFullYear();
  const miniCalMonth = nowDate.getMonth();
  const miniCalToday = nowDate.getDate();
  const miniCalMonthLabel = nowDate.toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
  });
  const firstDayOffset = new Date(miniCalYear, miniCalMonth, 1).getDay();
  const daysInMiniMonth = new Date(miniCalYear, miniCalMonth + 1, 0).getDate();
  const miniCalCells = [
    ...Array.from({ length: firstDayOffset }, () => null),
    ...Array.from({ length: daysInMiniMonth }, (_, i) => i + 1),
  ];

  async function submitTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTaskSubmitting(true);
    setTaskError("");
    if (taskStartDate && taskDueDate && taskDueDate < taskStartDate) {
      setTaskError("Due date must be on or after the start date.");
      setTaskSubmitting(false);
      return;
    }
    if (taskMembersError) {
      setTaskError("Reload project members before creating this task.");
      setTaskSubmitting(false);
      return;
    }
    try {
      await onCreateTask(taskProjectId, {
        title: taskTitle.trim(),
        description: taskDescription.trim() || undefined,
        assigneeId: taskAssigneeId || undefined,
        priority: taskPriority,
        status: taskStatus,
        startDate: taskStartDate || undefined,
        dueDate: taskDueDate || undefined,
      });
      setTaskTitle("");
      setTaskDescription("");
      setTaskAssigneeId("");
      setTaskPriority("NORMAL");
      setTaskStatus("TODO");
      setTaskStartDate("");
      setTaskDueDate("");
      setShowTaskForm(false);
    } catch (cause) {
      setTaskError(
        cause instanceof Error ? cause.message : "Task could not be created.",
      );
    } finally {
      setTaskSubmitting(false);
    }
  }

  function resetProjectForm() {
    setEditingProject(null);
    setProjectName("");
    setProjectDescription("");
    setProjectStatus("PLANNING");
    setProjectStartDate("");
    setProjectDueDate("");
    setProjectError("");
  }

  function openNewProject() {
    resetProjectForm();
    setProjectNotice("");
    setShowProjectForm(true);
  }

  function openEditProject(project: ProjectRecord) {
    setEditingProject(project);
    setProjectName(project.name);
    setProjectDescription(project.description ?? "");
    setProjectStatus(project.status);
    setProjectStartDate(project.startDate?.slice(0, 10) ?? "");
    setProjectDueDate(project.dueDate?.slice(0, 10) ?? "");
    setProjectError("");
    setProjectNotice("");
    setShowProjectForm(true);
  }

  async function submitProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setProjectSubmitting(true);
    setProjectError("");
    if (
      projectStartDate &&
      projectDueDate &&
      projectDueDate < projectStartDate
    ) {
      setProjectError("Due date must be on or after the start date.");
      setProjectSubmitting(false);
      return;
    }
    try {
      if (editingProject) {
        await onUpdateProject(editingProject, {
          name: projectName.trim(),
          description: projectDescription.trim() || null,
          status: projectStatus,
          startDate: projectStartDate || null,
          dueDate: projectDueDate || null,
        });
      } else {
        await onCreateProject({
          name: projectName.trim(),
          description: projectDescription.trim() || undefined,
          startDate: projectStartDate || undefined,
          dueDate: projectDueDate || undefined,
        });
      }
      resetProjectForm();
      setShowProjectForm(false);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        resetProjectForm();
        setShowProjectForm(false);
        setProjectNotice(
          "This project changed elsewhere. The latest version has been loaded; your draft was not saved.",
        );
      } else {
        setProjectError(
          cause instanceof Error
            ? cause.message
            : editingProject
              ? "Project could not be updated."
              : "Project could not be created.",
        );
      }
    } finally {
      setProjectSubmitting(false);
    }
  }

  async function loadProjectMembershipsFor(project: ProjectRecord) {
    setProjectMembershipsLoading(true);
    setProjectMembershipsError("");
    try {
      const response = await onLoadProjectMemberships(project.id);
      setProjectMemberships(response.memberships);
      setEligibleProjectMembers(response.eligibleMembers);
      setProjectMembershipsCanManage(response.canManage);
    } catch (cause) {
      setProjectMemberships([]);
      setEligibleProjectMembers([]);
      setProjectMembershipsCanManage(false);
      setProjectMembershipsError(
        cause instanceof Error
          ? cause.message
          : "Project members could not be loaded.",
      );
    } finally {
      setProjectMembershipsLoading(false);
    }
  }

  async function openProjectMembers(project: ProjectRecord) {
    setMembersProject(project);
    setAddMemberUserId("");
    setAddMemberRole("CONTRIBUTOR");
    setMemberError("");
    setMemberNotice("");
    await loadProjectMembershipsFor(project);
  }

  async function addSelectedProjectMember() {
    if (!membersProject || !addMemberUserId) return;
    setMemberActionUserId(addMemberUserId);
    setMemberError("");
    setMemberNotice("");
    try {
      await onAddProjectMember(
        membersProject.id,
        addMemberUserId,
        addMemberRole,
      );
      await loadProjectMembershipsFor(membersProject);
      setAddMemberUserId("");
      setAddMemberRole("CONTRIBUTOR");
      setMemberNotice("Project member added.");
    } catch (cause) {
      setMemberError(
        cause instanceof Error
          ? cause.message
          : "Project member could not be added.",
      );
    } finally {
      setMemberActionUserId("");
    }
  }

  async function changeProjectMemberRole(
    membership: ProjectMembershipRecord,
    accessRole: string,
  ) {
    if (!membersProject) return;
    setMemberActionUserId(membership.userId);
    setMemberError("");
    setMemberNotice("");
    try {
      await onUpdateProjectMember(
        membersProject.id,
        membership.userId,
        accessRole,
      );
      await loadProjectMembershipsFor(membersProject);
      setMemberNotice("Project role updated.");
    } catch (cause) {
      setMemberError(
        cause instanceof Error
          ? cause.message
          : "Project role could not be updated.",
      );
    } finally {
      setMemberActionUserId("");
    }
  }

  async function removeSelectedProjectMember(
    membership: ProjectMembershipRecord,
  ) {
    if (!membersProject) return;
    if (!window.confirm(`Remove ${membership.user.name} from this project?`))
      return;
    setMemberActionUserId(membership.userId);
    setMemberError("");
    setMemberNotice("");
    try {
      await onRemoveProjectMember(membersProject.id, membership.userId);
      await loadProjectMembershipsFor(membersProject);
      setMemberNotice("Project member removed.");
    } catch (cause) {
      setMemberError(
        cause instanceof Error
          ? cause.message
          : "Project member could not be removed.",
      );
    } finally {
      setMemberActionUserId("");
    }
  }

  async function reloadOrganizationDirectory() {
    const response = await onLoadOrganizationDirectory();
    setOrganizationMembers(response.members);
    setOrganizationInvitations(response.invitations);
  }

  async function updateSelectedOrganizationMember(
    member: OrganizationMember,
    data: { role?: string; status?: string },
  ) {
    setOrganizationActionId(member.userId);
    setOrganizationError("");
    setOrganizationNotice("");
    try {
      await onUpdateOrganizationMember(member.userId, data);
      await reloadOrganizationDirectory();
      setOrganizationNotice("Organization member updated.");
    } catch (cause) {
      setOrganizationError(
        cause instanceof Error
          ? cause.message
          : "Organization member could not be updated.",
      );
    } finally {
      setOrganizationActionId("");
    }
  }

  async function submitOrganizationInvitation(
    event: FormEvent<HTMLFormElement>,
  ) {
    event.preventDefault();
    setInviteSubmitting(true);
    setOrganizationError("");
    try {
      const result = await onCreateOrganizationInvitation({
        email: inviteEmail.trim(),
        role: inviteRole,
      });
      setLastInviteLink(`${window.location.origin}${result.acceptancePath}`);
      setInviteLinkCopied(false);
      setInviteEmail("");
      await reloadOrganizationDirectory();
      setOrganizationNotice(
        "Invitation created. Share the link with the invitee.",
      );
    } catch (cause) {
      setOrganizationError(
        cause instanceof Error
          ? cause.message
          : "Invitation could not be created.",
      );
    } finally {
      setInviteSubmitting(false);
    }
  }

  async function resendSelectedOrganizationInvitation(
    invitation: OrganizationInvitation,
  ) {
    setOrganizationActionId(invitation.id);
    setOrganizationError("");
    setOrganizationNotice("");
    try {
      const result = await onResendOrganizationInvitation(invitation.id);
      setLastInviteLink(`${window.location.origin}${result.acceptancePath}`);
      setInviteLinkCopied(false);
      await reloadOrganizationDirectory();
      setOrganizationNotice(
        "Invitation resent. Share the new link with the invitee.",
      );
    } catch (cause) {
      setOrganizationError(
        cause instanceof Error
          ? cause.message
          : "Invitation could not be resent.",
      );
    } finally {
      setOrganizationActionId("");
    }
  }

  async function revokeSelectedOrganizationInvitation(
    invitation: OrganizationInvitation,
  ) {
    if (!window.confirm(`Revoke the invitation for ${invitation.email}?`))
      return;
    setOrganizationActionId(invitation.id);
    setOrganizationError("");
    setOrganizationNotice("");
    try {
      await onRevokeOrganizationInvitation(invitation.id);
      await reloadOrganizationDirectory();
      setOrganizationNotice("Invitation revoked.");
    } catch (cause) {
      setOrganizationError(
        cause instanceof Error
          ? cause.message
          : "Invitation could not be revoked.",
      );
    } finally {
      setOrganizationActionId("");
    }
  }

  async function saveOrganizationSettings() {
    const name = orgSettingsName.trim();
    if (!name || !orgSettings?.canManageSettings || orgSettingsSaving) return;
    setOrgSettingsSaving(true);
    setOrgSettingsError("");
    setOrgSettingsNotice("");
    try {
      const updated = await onUpdateOrganizationSettings(name);
      setOrgSettings(updated);
      setOrgSettingsName(updated.organization.name);
      setOrgSettingsNotice("Organization name updated.");
    } catch (cause: unknown) {
      setOrgSettingsError(
        cause instanceof Error
          ? cause.message
          : "Organization settings could not be saved.",
      );
    } finally {
      setOrgSettingsSaving(false);
    }
  }

  async function reloadTeams() {
    const response = await onLoadTeams();
    setTeams(response.teams);
    setEligibleTeamMembers(response.eligibleMembers);
    setTeamsCanManage(response.canManage);
    setSelectedTeamId((selected) =>
      response.teams.some((team) => team.id === selected)
        ? selected
        : (response.teams[0]?.id ?? ""),
    );
    return response;
  }

  function resetTeamForm() {
    setEditingTeam(null);
    setTeamName("");
    setTeamDescription("");
    setTeamLeadUserId("");
    setTeamMemberUserIds([]);
    setTeamError("");
  }

  function openNewTeam() {
    resetTeamForm();
    setTeamNotice("");
    setShowTeamForm(true);
  }

  function openEditTeam(team: TeamRecord) {
    setEditingTeam(team);
    setTeamName(team.name);
    setTeamDescription(team.description ?? "");
    setTeamLeadUserId(team.leadUserId ?? "");
    setTeamMemberUserIds(team.members.map(({ userId }) => userId));
    setTeamError("");
    setTeamNotice("");
    setShowTeamForm(true);
  }

  async function submitTeam(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTeamSubmitting(true);
    setTeamError("");
    const data: TeamInput = {
      name: teamName.trim(),
      description: teamDescription.trim() || null,
      leadUserId: teamLeadUserId || null,
      memberUserIds: editingTeam ? undefined : teamMemberUserIds,
    };
    try {
      if (editingTeam) await onUpdateTeam(editingTeam, data);
      else await onCreateTeam(data);
      const response = await reloadTeams();
      if (!editingTeam) {
        const created = response.teams.find(
          (team) => team.name.toLowerCase() === data.name.toLowerCase(),
        );
        if (created) setSelectedTeamId(created.id);
      }
      resetTeamForm();
      setShowTeamForm(false);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        await reloadTeams().catch(() => undefined);
        resetTeamForm();
        setShowTeamForm(false);
        setTeamNotice(
          "This team changed elsewhere. The latest version has been loaded; your draft was not saved.",
        );
      } else {
        setTeamError(
          cause instanceof Error ? cause.message : "Team could not be saved.",
        );
      }
    } finally {
      setTeamSubmitting(false);
    }
  }

  async function deleteSelectedTeam(team: TeamRecord) {
    if (!window.confirm(`Delete the ${team.name} team?`)) return;
    setDeletingTeamId(team.id);
    setTeamNotice("");
    try {
      await onDeleteTeam(team);
      await reloadTeams();
    } catch (cause) {
      setTeamNotice(
        cause instanceof Error ? cause.message : "Team could not be deleted.",
      );
    } finally {
      setDeletingTeamId("");
    }
  }

  async function addSelectedTeamMember() {
    if (!selectedTeam || !addTeamMemberUserId) return;
    setTeamActionUserId(addTeamMemberUserId);
    setTeamError("");
    setTeamNotice("");
    try {
      await onAddTeamMember(selectedTeam.id, addTeamMemberUserId);
      await reloadTeams();
      setAddTeamMemberUserId("");
      setTeamNotice("Team member added.");
    } catch (cause) {
      setTeamError(
        cause instanceof Error
          ? cause.message
          : "Team member could not be added.",
      );
    } finally {
      setTeamActionUserId("");
    }
  }

  async function removeSelectedTeamMember(userId: string, name: string) {
    if (!selectedTeam) return;
    if (!window.confirm(`Remove ${name} from this team?`)) return;
    setTeamActionUserId(userId);
    setTeamError("");
    setTeamNotice("");
    try {
      await onRemoveTeamMember(selectedTeam.id, userId);
      await reloadTeams();
      setTeamNotice("Team member removed.");
    } catch (cause) {
      setTeamError(
        cause instanceof Error
          ? cause.message
          : "Team member could not be removed.",
      );
    } finally {
      setTeamActionUserId("");
    }
  }

  async function reloadNotifications() {
    const [items, count] = await Promise.all([
      onLoadNotifications(notificationsUnreadOnly),
      onLoadUnreadNotificationCount(),
    ]);
    setNotifications(items);
    setUnreadNotificationCount(count);
  }

  async function markNotificationAsRead(notification: NotificationRecord) {
    setNotificationActionId(notification.id);
    try {
      await onMarkNotificationRead(notification.id);
      await reloadNotifications();
    } catch (cause) {
      window.alert(
        cause instanceof Error
          ? cause.message
          : "Notification could not be marked as read.",
      );
    } finally {
      setNotificationActionId("");
    }
  }

  async function markAllNotificationsAsRead() {
    setNotificationActionId("all");
    try {
      await onMarkAllNotificationsRead();
      await reloadNotifications();
    } catch (cause) {
      window.alert(
        cause instanceof Error
          ? cause.message
          : "Notifications could not be marked as read.",
      );
    } finally {
      setNotificationActionId("");
    }
  }

  async function reloadWorkflows() {
    const response = await onLoadWorkflows();
    setWorkflows(response.workflows);
    setWorkflowExecutions(response.executions);
    setSelectedExecutionId((selected) =>
      response.executions.some((execution) => execution.id === selected)
        ? selected
        : (response.executions[0]?.id ?? ""),
    );
    return response;
  }

  function resetWorkflowForm() {
    setEditingWorkflow(null);
    setWorkflowName("");
    setWorkflowEvent("TASK_CREATED");
    setWorkflowEnabled(true);
    setWorkflowConditionProjectId("");
    setWorkflowConditionPriority("");
    setWorkflowConditionAssigneeId("");
    setWorkflowConditionFromStatus("");
    setWorkflowConditionToStatus("");
    setWorkflowActions([{ type: "NOTIFY_USER", userId: "" }]);
    setWorkflowError("");
  }

  function openNewWorkflow() {
    resetWorkflowForm();
    setWorkflowNotice("");
    setShowWorkflowForm(true);
  }

  function openEditWorkflow(workflow: WorkflowRuleRecord) {
    setEditingWorkflow(workflow);
    setWorkflowName(workflow.name);
    setWorkflowEvent(workflow.event);
    setWorkflowEnabled(workflow.enabled);
    const conditions = workflow.conditions as Record<string, unknown>;
    setWorkflowConditionProjectId(
      typeof conditions.projectId === "string" ? conditions.projectId : "",
    );
    setWorkflowConditionPriority(
      typeof conditions.priority === "string" ? conditions.priority : "",
    );
    setWorkflowConditionAssigneeId(
      typeof conditions.assigneeId === "string" ? conditions.assigneeId : "",
    );
    setWorkflowConditionFromStatus(
      typeof conditions.fromStatus === "string" ? conditions.fromStatus : "",
    );
    setWorkflowConditionToStatus(
      typeof conditions.toStatus === "string" ? conditions.toStatus : "",
    );
    setWorkflowActions(
      workflow.actions.length
        ? workflow.actions
        : [{ type: "NOTIFY_USER", userId: "" }],
    );
    setWorkflowError("");
    setWorkflowNotice("");
    setShowWorkflowForm(true);
  }

  function updateWorkflowAction(
    index: number,
    patch: Partial<WorkflowActionInput>,
  ) {
    setWorkflowActions((actions) =>
      actions.map((action, actionIndex) => {
        if (actionIndex !== index) return action;
        if (patch.type && patch.type !== action.type) {
          if (patch.type === "NOTIFY_USER")
            return { type: "NOTIFY_USER", userId: "" };
          if (patch.type === "ASSIGN_TASK")
            return { type: "ASSIGN_TASK", userId: "" };
          if (patch.type === "SET_TASK_PRIORITY")
            return { type: "SET_TASK_PRIORITY", priority: "NORMAL" };
          return { type: "SET_TASK_STATUS", status: "DONE" };
        }
        return { ...action, ...patch } as WorkflowActionInput;
      }),
    );
  }

  async function submitWorkflow(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setWorkflowSubmitting(true);
    setWorkflowError("");
    const conditions: Record<string, string> = {};
    if (workflowConditionProjectId)
      conditions.projectId = workflowConditionProjectId;
    if (workflowConditionPriority)
      conditions.priority = workflowConditionPriority;
    if (workflowConditionAssigneeId)
      conditions.assigneeId = workflowConditionAssigneeId;
    if (workflowConditionFromStatus)
      conditions.fromStatus = workflowConditionFromStatus;
    if (workflowConditionToStatus)
      conditions.toStatus = workflowConditionToStatus;
    const data = {
      name: workflowName.trim(),
      event: workflowEvent,
      enabled: workflowEnabled,
      conditions,
      actions: workflowActions,
    };
    try {
      if (editingWorkflow) await onUpdateWorkflow(editingWorkflow, data);
      else await onCreateWorkflow(data);
      await reloadWorkflows();
      resetWorkflowForm();
      setShowWorkflowForm(false);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        await reloadWorkflows().catch(() => undefined);
        resetWorkflowForm();
        setShowWorkflowForm(false);
        setWorkflowNotice(
          "This workflow changed elsewhere. The latest version has been loaded; your draft was not saved.",
        );
      } else {
        setWorkflowError(
          cause instanceof Error
            ? cause.message
            : "Workflow could not be saved.",
        );
      }
    } finally {
      setWorkflowSubmitting(false);
    }
  }

  async function deleteSelectedWorkflow(workflow: WorkflowRuleRecord) {
    if (!window.confirm(`Delete the ${workflow.name} workflow?`)) return;
    setWorkflowActionId(workflow.id);
    setWorkflowNotice("");
    try {
      await onDeleteWorkflow(workflow);
      await reloadWorkflows();
    } catch (cause) {
      setWorkflowNotice(
        cause instanceof Error
          ? cause.message
          : "Workflow could not be deleted.",
      );
    } finally {
      setWorkflowActionId("");
    }
  }

  async function retrySelectedWorkflowExecution(
    execution: WorkflowExecutionRecord,
  ) {
    setWorkflowActionId(execution.id);
    setWorkflowNotice("");
    try {
      await onRetryWorkflowExecution(execution.id);
      await reloadWorkflows();
      setWorkflowNotice("Workflow execution queued for retry.");
    } catch (cause) {
      setWorkflowNotice(
        cause instanceof Error
          ? cause.message
          : "Workflow execution could not be retried.",
      );
    } finally {
      setWorkflowActionId("");
    }
  }

  async function reloadIntegrations() {
    const response = await onLoadIntegrations();
    setWebhooks(response.webhooks);
    setWebhookDeliveries(response.deliveries);
    return response;
  }

  function resetWebhookForm() {
    setWebhookName("");
    setWebhookUrl("");
    setWebhookEvents(["TASK_CREATED"]);
    setWebhookEnabled(true);
  }

  async function submitWebhook(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setWebhookSubmitting(true);
    setIntegrationError("");
    try {
      const result = await onCreateWebhook({
        name: webhookName.trim(),
        url: webhookUrl.trim(),
        events: webhookEvents,
        enabled: webhookEnabled,
      });
      setLastWebhookSecret(result.secret);
      setWebhookSecretCopied(false);
      await reloadIntegrations();
      resetWebhookForm();
      setShowWebhookForm(false);
      setIntegrationNotice(
        "Webhook created. Store its signing secret now; it will not be shown again.",
      );
    } catch (cause) {
      setIntegrationError(
        cause instanceof Error
          ? cause.message
          : "Webhook could not be created.",
      );
    } finally {
      setWebhookSubmitting(false);
    }
  }

  async function toggleWebhookEnabled(webhook: WebhookEndpointRecord) {
    setWebhookActionId(webhook.id);
    setIntegrationError("");
    setIntegrationNotice("");
    try {
      await onUpdateWebhook(webhook, { enabled: !webhook.enabled });
      await reloadIntegrations();
    } catch (cause) {
      setIntegrationError(
        cause instanceof Error
          ? cause.message
          : "Webhook could not be updated.",
      );
    } finally {
      setWebhookActionId("");
    }
  }

  async function deleteSelectedWebhook(webhook: WebhookEndpointRecord) {
    if (!window.confirm(`Delete the ${webhook.name} webhook?`)) return;
    setWebhookActionId(webhook.id);
    setIntegrationError("");
    setIntegrationNotice("");
    try {
      await onDeleteWebhook(webhook);
      await reloadIntegrations();
    } catch (cause) {
      setIntegrationError(
        cause instanceof Error
          ? cause.message
          : "Webhook could not be deleted.",
      );
    } finally {
      setWebhookActionId("");
    }
  }

  async function testSelectedWebhook(webhook: WebhookEndpointRecord) {
    setWebhookActionId(webhook.id);
    setIntegrationError("");
    setIntegrationNotice("");
    try {
      await onTestWebhook(webhook.id);
      await reloadIntegrations();
      setIntegrationNotice("Test webhook delivery queued.");
    } catch (cause) {
      setIntegrationError(
        cause instanceof Error
          ? cause.message
          : "Test webhook could not be queued.",
      );
    } finally {
      setWebhookActionId("");
    }
  }

  async function retrySelectedWebhookDelivery(delivery: WebhookDeliveryRecord) {
    setWebhookActionId(delivery.id);
    setIntegrationError("");
    setIntegrationNotice("");
    try {
      await onRetryWebhookDelivery(delivery.id);
      await reloadIntegrations();
      setIntegrationNotice("Webhook delivery queued for retry.");
    } catch (cause) {
      setIntegrationError(
        cause instanceof Error
          ? cause.message
          : "Webhook delivery could not be retried.",
      );
    } finally {
      setWebhookActionId("");
    }
  }

  async function reloadExports() {
    const jobs = await onLoadExports();
    setExportJobs(jobs);
    return jobs;
  }

  function resetExportForm() {
    setExportType("TASKS");
    setExportFormat("CSV");
    setExportProjectId("");
    setExportStatus("");
    setExportDateFrom("");
    setExportDateTo("");
    setExportError("");
  }

  async function submitExport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setExportSubmitting(true);
    setExportError("");
    const filters: Record<string, string> = {};
    if (exportProjectId) filters.projectId = exportProjectId;
    if (exportType === "TASKS" && exportStatus) filters.status = exportStatus;
    if (exportDateFrom) filters.dateFrom = exportDateFrom;
    if (exportDateTo) filters.dateTo = exportDateTo;
    try {
      await onCreateExport({
        type: exportType,
        format: exportFormat,
        filters,
      });
      await reloadExports();
      resetExportForm();
      setShowExportForm(false);
      setExportNotice("Export queued. It will appear here when ready.");
    } catch (cause) {
      setExportError(
        cause instanceof Error ? cause.message : "Export could not be created.",
      );
    } finally {
      setExportSubmitting(false);
    }
  }

  async function downloadSelectedExport(job: ExportJobRecord) {
    setExportActionId(job.id);
    setExportError("");
    try {
      const blob = await onDownloadExport(job.id);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = job.fileName ?? `export-${job.id}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setExportError(
        cause instanceof Error
          ? cause.message
          : "Export could not be downloaded.",
      );
    } finally {
      setExportActionId("");
    }
  }

  async function deleteSelectedExport(job: ExportJobRecord) {
    if (!window.confirm("Delete this export job and file?")) return;
    setExportActionId(job.id);
    setExportError("");
    try {
      await onDeleteExport(job);
      await reloadExports();
    } catch (cause) {
      setExportError(
        cause instanceof Error ? cause.message : "Export could not be deleted.",
      );
    } finally {
      setExportActionId("");
    }
  }

  async function reloadMilestones() {
    if (!boardProjectId) return;
    const response = await onLoadMilestones(boardProjectId);
    setMilestones(response.milestones);
    setMilestoneCanUpdate(response.canUpdate);
  }

  function resetMilestoneForm() {
    setEditingMilestone(null);
    setMilestoneName("");
    setMilestoneDescription("");
    setMilestoneStatus("NOT_STARTED");
    setMilestoneOwnerId("");
    setMilestoneStartDate("");
    setMilestoneDueDate("");
    setMilestoneError("");
  }

  function openNewMilestone() {
    resetMilestoneForm();
    setMilestoneNotice("");
    setShowMilestoneForm(true);
  }

  function openEditMilestone(milestone: Milestone) {
    setEditingMilestone(milestone);
    setMilestoneName(milestone.name);
    setMilestoneDescription(milestone.description ?? "");
    setMilestoneStatus(milestone.status);
    setMilestoneOwnerId(milestone.owner?.id ?? "");
    setMilestoneStartDate(milestone.startDate?.slice(0, 10) ?? "");
    setMilestoneDueDate(milestone.dueDate?.slice(0, 10) ?? "");
    setMilestoneError("");
    setMilestoneNotice("");
    setShowMilestoneForm(true);
  }

  async function submitMilestone(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!boardProjectId) return;
    setMilestoneSubmitting(true);
    setMilestoneError("");
    if (
      milestoneStartDate &&
      milestoneDueDate &&
      milestoneDueDate < milestoneStartDate
    ) {
      setMilestoneError("Due date must be on or after the start date.");
      setMilestoneSubmitting(false);
      return;
    }
    if (milestoneMembersError) {
      setMilestoneError("Reload project members before saving this milestone.");
      setMilestoneSubmitting(false);
      return;
    }
    const data: MilestoneInput = {
      name: milestoneName.trim(),
      description: milestoneDescription.trim() || null,
      status: milestoneStatus,
      ownerId: milestoneOwnerId || null,
      startDate: milestoneStartDate || null,
      dueDate: milestoneDueDate || null,
    };
    try {
      if (editingMilestone) {
        await onUpdateMilestone(editingMilestone, data);
      } else {
        await onCreateMilestone(boardProjectId, data);
      }
      await reloadMilestones();
      resetMilestoneForm();
      setShowMilestoneForm(false);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        await reloadMilestones();
        resetMilestoneForm();
        setShowMilestoneForm(false);
        setMilestoneNotice(
          "This milestone changed elsewhere. The latest version has been loaded; your draft was not saved.",
        );
      } else {
        setMilestoneError(
          cause instanceof Error
            ? cause.message
            : "Milestone could not be saved.",
        );
      }
    } finally {
      setMilestoneSubmitting(false);
    }
  }

  async function deleteSelectedMilestone(milestone: Milestone) {
    if (
      !window.confirm(
        milestone.counts.tasks > 0
          ? `Delete ${milestone.name}? It still has linked tasks, so the server may reject this until they are reassigned.`
          : `Delete ${milestone.name}?`,
      )
    )
      return;
    setDeletingMilestoneId(milestone.id);
    setMilestoneNotice("");
    try {
      await onDeleteMilestone(milestone);
      await reloadMilestones();
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        await reloadMilestones().catch(() => undefined);
      }
      setMilestoneNotice(
        cause instanceof Error
          ? cause.message
          : "Milestone could not be deleted.",
      );
    } finally {
      setDeletingMilestoneId("");
    }
  }

  function beginTaskEdit(task: TaskDetail) {
    setTaskEditTitle(task.title);
    setTaskEditDescription(task.description ?? "");
    setTaskEditStatus(task.status);
    setTaskEditPriority(task.priority);
    setTaskEditAssigneeId(task.assignee?.id ?? "");
    setTaskEditStartDate(task.startDate?.slice(0, 10) ?? "");
    setTaskEditDueDate(task.dueDate?.slice(0, 10) ?? "");
    setTaskEditError("");
    setTaskDetailNotice("");
    setTaskEditOpen(true);
  }

  async function submitTaskEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!taskDetail) return;
    setTaskEditSubmitting(true);
    setTaskEditError("");
    if (
      taskEditStartDate &&
      taskEditDueDate &&
      taskEditDueDate < taskEditStartDate
    ) {
      setTaskEditError("Due date must be on or after the start date.");
      setTaskEditSubmitting(false);
      return;
    }
    if (taskEditMembersError) {
      setTaskEditError("Reload project members before saving this task.");
      setTaskEditSubmitting(false);
      return;
    }
    try {
      await onUpdateTaskDetails(taskDetail, {
        title: taskEditTitle.trim(),
        description: taskEditDescription.trim() || null,
        status: taskEditStatus,
        priority: taskEditPriority,
        assigneeId: taskEditAssigneeId || null,
        startDate: taskEditStartDate || null,
        dueDate: taskEditDueDate || null,
      });
      const latest = await onLoadTaskDetails({
        id: taskDetail.id,
        project: taskDetail.project,
      });
      setTaskDetail(latest);
      setTaskEditOpen(false);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        setTaskEditOpen(false);
        setTaskDetailNotice(
          "This task changed elsewhere. The latest details have been loaded; your draft was not saved.",
        );
        setTaskDetailRetry((retry) => retry + 1);
      } else {
        setTaskEditError(
          cause instanceof Error ? cause.message : "Task could not be saved.",
        );
      }
    } finally {
      setTaskEditSubmitting(false);
    }
  }

  async function submitSubtask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!taskDetail) return;
    setSubtaskSubmitting(true);
    setSubtaskError("");
    if (subtaskMembersError) {
      setSubtaskError("Reload project members before adding this subtask.");
      setSubtaskSubmitting(false);
      return;
    }
    try {
      await onCreateSubtask(taskDetail, {
        title: subtaskTitle.trim(),
        assigneeId: subtaskAssigneeId || null,
      });
      const latest = await onLoadTaskDetails({
        id: taskDetail.id,
        project: taskDetail.project,
      });
      setTaskDetail(latest);
      setSubtaskTitle("");
      setSubtaskAssigneeId("");
      setSubtaskFormOpen(false);
      setTaskDetailNotice("Subtask added to the checklist.");
    } catch (cause) {
      setSubtaskError(
        cause instanceof Error ? cause.message : "Subtask could not be added.",
      );
    } finally {
      setSubtaskSubmitting(false);
    }
  }

  async function toggleSubtaskCompletion(
    subtask: TaskSubtask,
    completed: boolean,
  ) {
    if (!taskDetail) return;
    setUpdatingSubtaskId(subtask.id);
    setTaskDetailNotice("");
    try {
      await onUpdateSubtaskStatus(
        taskDetail,
        subtask,
        completed ? "DONE" : "TODO",
      );
      const latest = await onLoadTaskDetails({
        id: taskDetail.id,
        project: taskDetail.project,
      });
      setTaskDetail(latest);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        setTaskDetailNotice(
          "This subtask changed elsewhere. The latest details have been loaded.",
        );
        setTaskDetailRetry((retry) => retry + 1);
      } else {
        setTaskDetailNotice(
          cause instanceof Error
            ? cause.message
            : "Subtask could not be updated.",
        );
      }
    } finally {
      setUpdatingSubtaskId("");
    }
  }

  async function reloadTaskComments(task: TaskDetail) {
    const comments = await onLoadTaskComments({
      id: task.id,
      project: task.project,
    });
    setTaskComments(comments);
    return comments;
  }

  async function reloadTaskAttachments(task: TaskDetail) {
    const attachments = await onLoadTaskAttachments({
      id: task.id,
      project: task.project,
    });
    setTaskAttachments(attachments);
    return attachments;
  }

  async function submitTaskAttachment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!taskDetail || !attachmentFile) return;
    const form = event.currentTarget;
    setAttachmentSubmitting(true);
    setAttachmentError("");
    try {
      await onUploadTaskAttachment(taskDetail, attachmentFile);
      const latest = await onLoadTaskDetails({
        id: taskDetail.id,
        project: taskDetail.project,
      });
      setTaskDetail(latest);
      await reloadTaskAttachments(latest);
      setAttachmentFile(null);
      form.reset();
      setTaskDetailNotice("Attachment uploaded.");
    } catch (cause) {
      setAttachmentError(
        cause instanceof Error
          ? cause.message
          : "Attachment could not be uploaded.",
      );
    } finally {
      setAttachmentSubmitting(false);
    }
  }

  async function openTaskAttachment(
    attachment: TaskAttachment,
    inline: boolean,
  ) {
    if (!taskDetail) return;
    setAttachmentError("");
    try {
      const blob = await onDownloadTaskAttachment(
        taskDetail,
        attachment.id,
        inline,
      );
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      if (inline) {
        link.target = "_blank";
        link.rel = "noopener";
      } else {
        link.download = attachment.fileName;
      }
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setAttachmentError(
        cause instanceof Error
          ? cause.message
          : "Attachment could not be opened.",
      );
    }
  }

  async function deleteSelectedAttachment(attachment: TaskAttachment) {
    if (!taskDetail) return;
    if (!window.confirm(`Delete ${attachment.fileName}?`)) return;
    setDeletingAttachmentId(attachment.id);
    setAttachmentError("");
    try {
      await onDeleteTaskAttachment(taskDetail, attachment.id);
      const latest = await onLoadTaskDetails({
        id: taskDetail.id,
        project: taskDetail.project,
      });
      setTaskDetail(latest);
      await reloadTaskAttachments(latest);
    } catch (cause) {
      setAttachmentError(
        cause instanceof Error
          ? cause.message
          : "Attachment could not be deleted.",
      );
    } finally {
      setDeletingAttachmentId("");
    }
  }

  async function submitTaskComment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!taskDetail) return;
    setCommentSubmitting(true);
    setCommentError("");
    try {
      await onCreateTaskComment(taskDetail, {
        body: commentDraft.trim(),
        mentionUserIds: commentMentionUserIds,
      });
      const latest = await onLoadTaskDetails({
        id: taskDetail.id,
        project: taskDetail.project,
      });
      setTaskDetail(latest);
      await reloadTaskComments(latest);
      setCommentDraft("");
      setCommentMentionUserIds([]);
      setTaskDetailNotice("Comment added.");
    } catch (cause) {
      setCommentError(
        cause instanceof Error ? cause.message : "Comment could not be added.",
      );
    } finally {
      setCommentSubmitting(false);
    }
  }

  async function submitTaskCommentReply(
    event: FormEvent<HTMLFormElement>,
    parent: TaskComment,
  ) {
    event.preventDefault();
    if (!taskDetail) return;
    setReplySubmitting(true);
    setCommentError("");
    try {
      await onCreateTaskComment(taskDetail, {
        body: replyDraft.trim(),
        parentId: parent.id,
        mentionUserIds: replyMentionUserIds,
      });
      const latest = await onLoadTaskDetails({
        id: taskDetail.id,
        project: taskDetail.project,
      });
      setTaskDetail(latest);
      await reloadTaskComments(latest);
      setReplyDraft("");
      setReplyMentionUserIds([]);
      setReplyingCommentId("");
      setTaskDetailNotice("Reply added.");
    } catch (cause) {
      setCommentError(
        cause instanceof Error ? cause.message : "Reply could not be added.",
      );
    } finally {
      setReplySubmitting(false);
    }
  }

  async function toggleTaskCommentReaction(
    comment: TaskComment,
    emoji: string,
  ) {
    if (!taskDetail) return;
    const existing = comment.reactions.find(
      (reaction) => reaction.emoji === emoji,
    );
    setCommentActionId(comment.id);
    setCommentError("");
    try {
      if (existing?.reactedByMe) {
        await onRemoveTaskCommentReaction(taskDetail, comment.id, emoji);
      } else {
        await onSetTaskCommentReaction(taskDetail, comment.id, emoji);
      }
      await reloadTaskComments(taskDetail);
    } catch (cause) {
      setCommentError(
        cause instanceof Error
          ? cause.message
          : "Reaction could not be updated.",
      );
    } finally {
      setCommentActionId("");
    }
  }

  async function submitTaskCommentEdit(
    event: FormEvent<HTMLFormElement>,
    comment: TaskComment,
  ) {
    event.preventDefault();
    if (!taskDetail) return;
    setCommentActionId(comment.id);
    setCommentError("");
    try {
      await onUpdateTaskComment(
        taskDetail,
        comment.id,
        editingCommentBody.trim(),
      );
      await reloadTaskComments(taskDetail);
      setEditingCommentId("");
      setEditingCommentBody("");
    } catch (cause) {
      setCommentError(
        cause instanceof Error
          ? cause.message
          : "Comment could not be updated.",
      );
    } finally {
      setCommentActionId("");
    }
  }

  async function deleteSelectedComment(comment: TaskComment) {
    if (!taskDetail) return;
    if (!window.confirm("Delete this comment?")) return;
    setCommentActionId(comment.id);
    setCommentError("");
    try {
      await onDeleteTaskComment(taskDetail, comment.id);
      const latest = await onLoadTaskDetails({
        id: taskDetail.id,
        project: taskDetail.project,
      });
      setTaskDetail(latest);
      await reloadTaskComments(latest);
      if (editingCommentId === comment.id) {
        setEditingCommentId("");
        setEditingCommentBody("");
      }
      if (replyingCommentId === comment.id) {
        setReplyingCommentId("");
        setReplyDraft("");
        setReplyMentionUserIds([]);
      }
    } catch (cause) {
      setCommentError(
        cause instanceof Error
          ? cause.message
          : "Comment could not be deleted.",
      );
    } finally {
      setCommentActionId("");
    }
  }

  async function changeTaskStatus(task: TaskUpdateTarget, status: string) {
    try {
      await onUpdateTask(task, status);
      setSelectedTaskIds((selected) =>
        selected.filter((taskId) => taskId !== task.id),
      );
    } catch (cause) {
      window.alert(
        cause instanceof Error
          ? cause.message
          : "Task status could not be changed.",
      );
    }
  }

  function toggleTaskSort(field: TaskListSortField) {
    setTaskTableSort((current) => ({
      field,
      direction:
        current.field === field && current.direction === "asc" ? "desc" : "asc",
    }));
    setTaskTablePage(1);
  }

  async function applyBulkTaskStatus() {
    if (!selectedRows.length) return;
    setBulkUpdating(true);
    try {
      await onBulkUpdateTasks(
        selectedRows.map(({ id, version }) => ({
          id,
          expectedVersion: version,
        })),
        bulkTaskStatus,
      );
      setSelectedTaskIds([]);
    } catch (cause) {
      window.alert(
        cause instanceof Error
          ? cause.message
          : "The selected tasks could not be updated.",
      );
    } finally {
      setBulkUpdating(false);
    }
  }

  async function rescheduleTask(
    task: DueDateUpdateTarget,
    dueDate: string | null,
  ) {
    try {
      await onUpdateTaskDueDate(task, dueDate);
    } catch (cause) {
      window.alert(
        cause instanceof Error
          ? cause.message
          : "The task could not be rescheduled.",
      );
    }
  }

  function moveCalendar(amount: number) {
    setCalendarDate((current) => {
      const next = new Date(current);
      if (calendarMode === "month") {
        next.setUTCDate(1);
        next.setUTCMonth(next.getUTCMonth() + amount);
      } else {
        next.setUTCDate(next.getUTCDate() + amount * 7);
      }
      return next;
    });
  }

  function renderCommentReactions(comment: TaskComment) {
    return (
      <div aria-label="Comment reactions" className="task-comment-reactions">
        {commentReactionEmojis.map((emoji) => {
          const reaction = comment.reactions.find(
            (candidate) => candidate.emoji === emoji,
          );
          const active = Boolean(reaction?.reactedByMe);
          return (
            <button
              aria-label={`${active ? "Remove" : "Add"} ${emoji} reaction to comment by ${comment.author.name}`}
              aria-pressed={active}
              className={`task-comment-reaction${active ? " is-active" : ""}`}
              disabled={
                !taskDetail?.canUpdate || commentActionId === comment.id
              }
              key={emoji}
              onClick={() => void toggleTaskCommentReaction(comment, emoji)}
              type="button"
            >
              <span aria-hidden="true">{emoji}</span>
              {reaction && <span>{reaction.count}</span>}
            </button>
          );
        })}
      </div>
    );
  }

  function renderCommentEditForm(comment: TaskComment) {
    return (
      <form
        className="task-form task-comment-edit-form"
        onSubmit={(event) => submitTaskCommentEdit(event, comment)}
      >
        <label htmlFor={`edit-comment-${comment.id}`}>Edit comment</label>
        <textarea
          id={`edit-comment-${comment.id}`}
          maxLength={2000}
          onChange={(event) => setEditingCommentBody(event.target.value)}
          required
          rows={3}
          value={editingCommentBody}
        />
        <div className="modal-actions">
          <button
            className="button button-secondary"
            disabled={commentActionId === comment.id}
            onClick={() => {
              setEditingCommentId("");
              setEditingCommentBody("");
            }}
            type="button"
          >
            Cancel
          </button>
          <button
            className="button button-primary"
            disabled={commentActionId === comment.id}
            type="submit"
          >
            {commentActionId === comment.id ? "Saving…" : "Save comment"}
          </button>
        </div>
      </form>
    );
  }

  function renderMentionPicker({
    id,
    onAddMember,
    onRemoveMember,
    selectedUserIds,
  }: {
    id: string;
    onAddMember: (member: ProjectTaskMember) => void;
    onRemoveMember: (userId: string) => void;
    selectedUserIds: string[];
  }): ReactNode {
    return (
      <>
        <label htmlFor={id}>
          Mention <span className="optional-label">optional</span>
        </label>
        <select
          disabled={commentMembersLoading}
          id={id}
          onChange={(event) => {
            const member = commentMembers.find(
              (candidate) => candidate.id === event.target.value,
            );
            if (member) onAddMember(member);
            event.currentTarget.value = "";
          }}
        >
          <option value="">
            {commentMembersLoading
              ? "Loading project members…"
              : "Select a project member"}
          </option>
          {commentMembers.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name} · {member.accessRole.toLowerCase()}
            </option>
          ))}
        </select>
        {commentMembersError && (
          <div className="task-edit-member-error" role="alert">
            {commentMembersError}
            <button
              className="button button-secondary"
              onClick={() => setCommentMembersRetry((retry) => retry + 1)}
              type="button"
            >
              Retry
            </button>
          </div>
        )}
        {selectedUserIds.length > 0 && (
          <div className="comment-mention-chips">
            {selectedUserIds.map((userId) => {
              const member = commentMembers.find(
                (candidate) => candidate.id === userId,
              );
              if (!member) return null;
              return (
                <span className="comment-mention-chip" key={userId}>
                  @{member.name}
                  <button
                    aria-label={`Remove mention of ${member.name}`}
                    onClick={() => onRemoveMember(userId)}
                    type="button"
                  >
                    ×
                  </button>
                </span>
              );
            })}
          </div>
        )}
      </>
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="Main navigation">
        <a
          aria-label="WorkSphere home"
          className="brand"
          href="/"
          onClick={(event) => {
            event.preventDefault();
            onGoOverview();
          }}
        >
          <BrandMark />
          <span className="brand-name">
            WorkSphere<small>WORKSPACE OS</small>
          </span>
        </a>

        <label className="workspace-switcher" htmlFor="workspace-select">
          <span className="workspace-avatar">
            {initials(dashboard.organization.name).slice(0, 2)}
          </span>
          <span className="workspace-copy">
            <strong>{dashboard.organization.name}</strong>
            <small>Organization workspace</small>
          </span>
          <select
            aria-label="Select organization"
            id="workspace-select"
            onChange={(event) => onSelectOrganization(event.target.value)}
            value={organizationId}
          >
            {organizations.map((organization) => (
              <option key={organization.id} value={organization.id}>
                {organization.name}
              </option>
            ))}
          </select>
          <span className="workspace-chevron" aria-hidden="true">
            ⌄
          </span>
        </label>

        <nav className="nav-groups">
          <div className="nav-group">
            <span className="nav-label">Workspace</span>
            <NavButton active={view === "overview"} onClick={onGoOverview}>
              <span className="nav-icon">▦</span>Overview
            </NavButton>
            <NavButton
              active={view === "projects"}
              onClick={() => void onOpenProjects()}
            >
              <span className="nav-icon">▣</span>Projects
            </NavButton>
            <NavButton
              active={view === "tasks"}
              onClick={() => void onOpenTasks()}
            >
              <span className="nav-icon">◉</span>My work
            </NavButton>
            <NavButton
              active={view === "board"}
              onClick={() => void onOpenBoard()}
            >
              <span className="nav-icon">☷</span>Task board
            </NavButton>
            <NavButton
              active={view === "calendar"}
              onClick={() => void onOpenCalendar()}
            >
              <span className="nav-icon">▤</span>Calendar
            </NavButton>
          </div>
          <div className="nav-group">
            <span className="nav-label">Plan</span>
            <NavButton
              active={view === "list"}
              onClick={() => void onOpenTaskList()}
            >
              <span className="nav-icon">☰</span>Tasks
            </NavButton>
            <NavButton
              active={view === "milestones"}
              onClick={() => void onOpenMilestones()}
            >
              <span className="nav-icon">◇</span>Milestones
            </NavButton>
          </div>
          <div className="nav-group">
            <span className="nav-label">People</span>
            <NavButton
              active={view === "teams"}
              onClick={() => void onOpenTeams()}
            >
              <span className="nav-icon">♙</span>Teams
            </NavButton>
            <NavButton
              active={view === "members"}
              onClick={() => void onOpenMembers()}
            >
              <span className="nav-icon">♧</span>Members
            </NavButton>
          </div>
          <div className="nav-group">
            <span className="nav-label">Manage</span>
            <NavButton
              active={view === "notifications"}
              onClick={() => void onOpenNotifications()}
            >
              <span className="nav-icon">◎</span>Inbox
              {unreadNotificationCount > 0 && (
                <span className="nav-badge">
                  {unreadNotificationCount > 99
                    ? "99+"
                    : unreadNotificationCount}
                </span>
              )}
            </NavButton>
            {canViewAudit && (
              <NavButton
                active={view === "audit"}
                onClick={() => void onOpenAudit()}
              >
                <span className="nav-icon">◷</span>Audit log
              </NavButton>
            )}
            <NavButton
              active={view === "automations"}
              onClick={() => void onOpenAutomations()}
            >
              <span className="nav-icon">ϟ</span>Automations
            </NavButton>
            <NavButton
              active={view === "analytics"}
              onClick={() => void onOpenAnalytics()}
            >
              <span className="nav-icon">▥</span>Analytics
            </NavButton>
            <NavButton
              active={view === "integrations"}
              onClick={() => void onOpenIntegrations()}
            >
              <span className="nav-icon">↗</span>Integrations
            </NavButton>
            <NavButton
              active={view === "reports"}
              onClick={() => void onOpenReports()}
            >
              <span className="nav-icon">↧</span>Reports
            </NavButton>
            <NavButton
              active={view === "settings"}
              onClick={() => void onOpenSettings()}
            >
              <span className="nav-icon">⚙</span>Settings
            </NavButton>
            {user.platformRole === "PLATFORM_ADMIN" && (
              <NavButton
                active={false}
                onClick={() => {
                  router.push("/platform");
                }}
              >
                <span className="nav-icon">♜</span>Platform console
              </NavButton>
            )}
          </div>
        </nav>

        <div className="sidebar-bottom">
          <div className="assistant-card">
            <strong>
              <span>✦</span> WorkSphere Insights
            </strong>
            <p>
              {role === "TEAM_MEMBER"
                ? "Track your assigned tasks, deadlines, and daily progress."
                : "View delivery health, cycle time, and team workload metrics."}
            </p>
            <button
              onClick={() =>
                void (role === "TEAM_MEMBER" ? onOpenTasks() : onOpenAnalytics())
              }
              type="button"
            >
              {role === "TEAM_MEMBER" ? "Open My Work →" : "Explore insights →"}
            </button>
          </div>
          <button
            className="profile"
            onClick={() => {
              setProfileNameInput(user.name);
              setProfileError("");
              setProfileSuccess("");
              setProfileTab("details");
              setProfileDrawerOpen(true);
            }}
            title="Open profile"
            type="button"
          >
            <span className="avatar avatar-user">{initials(user.name)}</span>
            <span className="profile-copy">
              <strong>{user.name}</strong>
              <small>{displayRole(role)}</small>
            </span>
            <span className="profile-menu" aria-hidden="true">
              ⋮
            </span>
          </button>
        </div>
      </aside>

      <main className="main-panel" id="overview">
        <header className="topbar">
          <div className="breadcrumb">
            <span>{dashboard.organization.name}</span>
            <span aria-hidden="true">›</span>
            <strong>
              {view === "settings"
                ? "Settings"
                : view === "audit"
                  ? "Audit log"
                  : view === "projects"
                    ? "Projects"
                    : view === "milestones"
                      ? "Milestones"
                      : view === "teams"
                        ? "Teams"
                        : view === "members"
                          ? "Members"
                          : view === "notifications"
                            ? "Inbox"
                            : view === "automations"
                              ? "Automations"
                              : view === "analytics"
                                ? "Analytics"
                                : view === "integrations"
                                  ? "Integrations"
                                  : view === "reports"
                                    ? "Reports"
                                    : view === "calendar"
                                      ? "Task calendar"
                                      : view === "board"
                                        ? "Task board"
                                        : view === "list"
                                          ? "Tasks"
                                          : view === "tasks"
                                            ? "My work"
                                            : "Overview"}
            </strong>
          </div>
          <div className="topbar-actions">
            <label className="search-box">
              <span aria-hidden="true">⌕</span>
              <input
                aria-label="Search workspace"
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search anything..."
                value={query}
              />
            </label>
            <button
              aria-label="Open notifications"
              className="topbar-bell-btn"
              onClick={() => void onOpenNotifications()}
              title="Notifications"
              type="button"
            >
              <span aria-hidden="true">🔔</span>
              {unreadNotificationCount > 0 && (
                <span className="topbar-bell-badge">
                  {unreadNotificationCount}
                </span>
              )}
            </button>
            <span className="role-label">{displayRole(role)}</span>
            <button
              aria-label="Open profile"
              className="top-avatar"
              onClick={() => {
                setProfileNameInput(user.name);
                setProfileError("");
                setProfileSuccess("");
                setProfileTab("details");
                setProfileDrawerOpen(true);
              }}
              title={`${user.name} · View profile`}
              type="button"
            >
              {initials(user.name)}
            </button>
          </div>
        </header>

        <div className="dashboard-content">
          {loading && (
            <div className="refresh-line" role="status">
              Refreshing workspace data…
            </div>
          )}
          {view === "overview" ? (
            <section
              aria-label="Workspace overview banner"
              className="overview-hero"
            >
              <div className="overview-hero-copy">
                <p className="overview-hero-eyebrow">
                  Welcome back, {user.name.split(" ")[0] || user.name} 👋
                </p>
                <h1>Here&apos;s your overview</h1>
                <p>
                  Track your projects, manage tasks and achieve more, all in one
                  place.
                </p>
              </div>
              <div className="overview-hero-right">
                <div className="overview-hero-meta">
                  <span className="overview-date-pill">{today}</span>
                  <span className="overview-quote">
                    &ldquo;Dream big, Achieve more!&rdquo;
                  </span>
                </div>
                <div className="overview-hero-actions">
                  <button
                    aria-pressed={onlyOverdue}
                    className={`button button-secondary${onlyOverdue ? " filter-active" : ""}`}
                    onClick={() => setOnlyOverdue((value) => !value)}
                    type="button"
                  >
                    Filter overdue
                  </button>
                  <button
                    className="button button-primary"
                    onClick={() => setShowTaskForm(true)}
                    type="button"
                  >
                    <span aria-hidden="true">＋</span> Create new
                  </button>
                </div>
              </div>
            </section>
          ) : (
            <div className="welcome-row">
              <div>
                <div className="date-chip">
                  <span
                    className={`module-pill ${
                      view === "projects"
                        ? "module-tone-projects"
                        : view === "tasks" ||
                            view === "board" ||
                            view === "list" ||
                            view === "milestones"
                          ? "module-tone-tasks"
                          : view === "calendar"
                            ? "module-tone-calendar"
                            : view === "teams" || view === "members"
                              ? "module-tone-teams"
                              : view === "analytics" || view === "reports"
                                ? "module-tone-analytics"
                                : view === "notifications"
                                  ? "module-tone-notifications"
                                  : view === "settings"
                                    ? "module-tone-settings"
                                    : "module-tone-admin"
                    }`}
                  >
                    {view === "settings"
                      ? "SETTINGS"
                      : view === "audit"
                        ? "AUDIT LOG"
                        : view === "projects"
                          ? "PORTFOLIO"
                          : view === "reports"
                            ? "REPORTS"
                            : view === "integrations"
                              ? "INTEGRATIONS"
                              : view === "automations"
                                ? "AUTOMATIONS"
                                : view === "notifications"
                                  ? "INBOX"
                                  : view === "analytics"
                                    ? "INSIGHTS"
                                    : view === "teams"
                                      ? "TEAMS"
                                      : view === "members"
                                        ? "MEMBERSHIP"
                                        : view === "milestones"
                                          ? "MILESTONES"
                                          : view === "calendar"
                                            ? "CALENDAR"
                                            : view === "board"
                                              ? "TASK BOARD"
                                              : view === "list"
                                                ? "TASK LIST"
                                                : "MY WORK"}
                  </span>
                  <span>{today.toUpperCase()}</span>
                </div>
              <h1>
                {view === "settings" ? (
                  "Organization settings"
                ) : view === "audit" ? (
                  "Audit log"
                ) : view === "projects" ? (
                  "Project portfolio"
                ) : view === "reports" ? (
                  "Reports"
                ) : view === "integrations" ? (
                  "Integrations"
                ) : view === "automations" ? (
                  "Automations"
                ) : view === "notifications" ? (
                  "Notifications"
                ) : view === "analytics" ? (
                  "Analytics"
                ) : view === "teams" ? (
                  "Teams"
                ) : view === "members" ? (
                  "Organization members"
                ) : view === "milestones" ? (
                  "Milestones"
                ) : view === "calendar" ? (
                  "Task calendar"
                ) : view === "board" ? (
                  "Task board"
                ) : view === "list" ? (
                  "Tasks"
                ) : view === "tasks" ? (
                  "My work"
                ) : (
                  <>
                    Here&apos;s your overview <span aria-hidden="true">✦</span>
                  </>
                )}
              </h1>
              <p className="welcome-copy">
                {view === "settings"
                  ? "Workspace identity, slug, and organization details."
                  : view === "audit"
                    ? "Security and compliance activity recorded for this organization."
                    : view === "projects"
                      ? "Manage project status, owners, timelines and delivery progress."
                      : view === "reports"
                        ? "Download scoped task and activity exports as CSV or JSON."
                        : view === "integrations"
                          ? "Outbound signed webhooks and delivery history."
                          : view === "automations"
                            ? "Rules that react to task, milestone, and project events."
                            : view === "notifications"
                              ? "Assignments, mentions, and task comments that need your attention."
                              : view === "analytics"
                                ? "Delivery health, workload, cycle time, and completed work trends."
                                : view === "teams"
                                  ? "Group people into delivery teams with leads and membership."
                                  : view === "members"
                                    ? "Manage organization access, roles, member status, and invitations."
                                    : view === "milestones"
                                      ? "Track delivery milestones, owners, dates and linked task progress."
                                      : view === "calendar"
                                        ? "See upcoming work and reschedule tasks on the calendar."
                                        : view === "board"
                                          ? "Plan and move project work through each stage."
                                          : view === "list"
                                            ? "Sort, filter, and update tasks across your project."
                                            : view === "tasks"
                                              ? "Your assigned work, due dates and current priorities."
                                              : "Here's what's happening across your workspace today."}
              </p>
            </div>
            {view === "projects" ? (
              <div className="welcome-actions">
                {canCreateProject && (
                  <button
                    className="button button-primary"
                    onClick={openNewProject}
                    type="button"
                  >
                    <span aria-hidden="true">＋</span> New project
                  </button>
                )}
              </div>
            ) : view === "reports" ? (
              <div className="welcome-actions">
                <span className="panel-kicker">
                  {exportJobs.length} exports
                </span>
                <button
                  className="button button-primary"
                  onClick={() => setShowExportForm(true)}
                  type="button"
                >
                  <span aria-hidden="true">＋</span> New export
                </button>
              </div>
            ) : view === "integrations" ? (
              <div className="welcome-actions">
                <span className="panel-kicker">{webhooks.length} webhooks</span>
                {workflowsCanManage && (
                  <button
                    className="button button-primary"
                    onClick={() => setShowWebhookForm(true)}
                    type="button"
                  >
                    <span aria-hidden="true">＋</span> New webhook
                  </button>
                )}
              </div>
            ) : view === "automations" ? (
              <div className="welcome-actions">
                <span className="panel-kicker">
                  {workflows.filter((workflow) => workflow.enabled).length}{" "}
                  enabled
                </span>
                {workflowsCanManage && (
                  <button
                    className="button button-primary"
                    onClick={openNewWorkflow}
                    type="button"
                  >
                    <span aria-hidden="true">＋</span> New rule
                  </button>
                )}
              </div>
            ) : view === "notifications" ? (
              <div className="welcome-actions">
                <span className="panel-kicker">
                  {unreadNotificationCount} unread
                </span>
                <button
                  className="button button-secondary"
                  disabled={
                    unreadNotificationCount === 0 ||
                    notificationActionId === "all"
                  }
                  onClick={() => void markAllNotificationsAsRead()}
                  type="button"
                >
                  Mark all read
                </button>
              </div>
            ) : view === "analytics" ? (
              <div className="welcome-actions">
                <label className="analytics-range-label">
                  Range
                  <select
                    aria-label="Analytics range in days"
                    onChange={(event) =>
                      setAnalyticsRangeDays(Number(event.target.value))
                    }
                    value={analyticsRangeDays}
                  >
                    <option value={7}>Last 7 days</option>
                    <option value={30}>Last 30 days</option>
                    <option value={90}>Last 90 days</option>
                  </select>
                </label>
              </div>
            ) : view === "teams" ? (
              <div className="welcome-actions">
                <span className="panel-kicker">{teams.length} teams</span>
                {teamsCanManage && (
                  <button
                    className="button button-primary"
                    onClick={openNewTeam}
                    type="button"
                  >
                    <span aria-hidden="true">＋</span> New team
                  </button>
                )}
              </div>
            ) : view === "members" ? (
              <div className="welcome-actions">
                <span className="panel-kicker">
                  {organizationMembers.length} members
                </span>
                {(role === "OWNER" || role === "PROJECT_MANAGER") && (
                  <button
                    className="button button-primary"
                    onClick={() => setShowInviteForm(true)}
                    type="button"
                  >
                    <span aria-hidden="true">＋</span> Invite member
                  </button>
                )}
              </div>
            ) : view === "milestones" ? (
              <div className="welcome-actions">
                <span className="panel-kicker">
                  {milestones.length} milestones
                </span>
                {milestoneCanUpdate && (
                  <button
                    className="button button-primary"
                    onClick={openNewMilestone}
                    type="button"
                  >
                    <span aria-hidden="true">＋</span> New milestone
                  </button>
                )}
              </div>
            ) : view === "calendar" ? (
              <div className="welcome-actions">
                <span className="panel-kicker">
                  {visibleCalendarTasks.length} calendar tasks
                </span>
                {canCreateProject && (
                  <button
                    className="button button-primary"
                    onClick={() => {
                      setTaskProjectId(
                        calendarProjectFilter !== "ALL"
                          ? calendarProjectFilter
                          : (projects[0]?.id ?? ""),
                      );
                      setShowTaskForm(true);
                    }}
                    type="button"
                  >
                    <span aria-hidden="true">＋</span> Create task
                  </button>
                )}
              </div>
            ) : view === "board" ? (
              <div className="welcome-actions">
                <span className="panel-kicker">
                  {filteredBoardTasks.length} tasks on this board
                </span>
                {canCreateProject && (
                  <button
                    className="button button-primary"
                    onClick={() => {
                      setTaskProjectId(boardProjectId);
                      setShowTaskForm(true);
                    }}
                    type="button"
                  >
                    <span aria-hidden="true">＋</span> Create task
                  </button>
                )}
              </div>
            ) : view === "list" ? (
              <div className="welcome-actions">
                <span className="panel-kicker">
                  {filteredTaskTableRows.length} tasks
                </span>
                {canCreateProject && (
                  <button
                    className="button button-primary"
                    onClick={() => {
                      setTaskProjectId(boardProjectId);
                      setShowTaskForm(true);
                    }}
                    type="button"
                  >
                    <span aria-hidden="true">＋</span> Create task
                  </button>
                )}
              </div>
            ) : view === "tasks" ? (
              <div className="welcome-actions">
                <span className="panel-kicker">
                  {taskSummary.total} assigned tasks
                </span>
              </div>
            ) : view === "settings" || view === "audit" ? null : (
              <div className="welcome-actions">
                <button
                  className={`button button-secondary${onlyOverdue ? " filter-active" : ""}`}
                  onClick={() => setOnlyOverdue((value) => !value)}
                  type="button"
                  aria-pressed={onlyOverdue}
                >
                  Filter
                </button>
                <button
                  className="button button-primary"
                  onClick={() => setShowTaskForm(true)}
                  type="button"
                >
                  <span aria-hidden="true">＋</span> Create new
                </button>
              </div>
            )}
          </div>
          )}

          {view === "settings" ? (
            <>
              <section className="stats-grid" aria-label="Organization summary">
                <PortfolioStat
                  label="Members"
                  count={orgSettings?.organization.counts.members ?? 0}
                  tone="violet"
                />
                <PortfolioStat
                  label="Projects"
                  count={orgSettings?.organization.counts.projects ?? 0}
                  tone="blue"
                />
                <PortfolioStat
                  label="Teams"
                  count={orgSettings?.organization.counts.teams ?? 0}
                  tone="green"
                />
              </section>
              <div className="analytics-visual-grid">
                <section className="panel portfolio-panel" style={{ marginTop: 0 }}>
                  <div className="panel-heading portfolio-heading">
                    <div>
                      <h2>Workspace Identity</h2>
                      <p>
                        Manage organization name, slug, and lifecycle status for{" "}
                        {dashboard.organization.name}.
                      </p>
                    </div>
                    <span className="module-pill module-tone-settings">
                      {orgSettings ? displayRole(orgSettings.role) : displayRole(role)}
                    </span>
                  </div>
                  {orgSettingsNotice && (
                    <p className="task-detail-notice" role="status">
                      {orgSettingsNotice}
                    </p>
                  )}
                  {orgSettingsLoading ? (
                    <div className="task-detail-message" role="status">
                      Loading organization settings…
                    </div>
                  ) : !orgSettings ? (
                    <div className="task-detail-message" role="alert">
                      <p>
                        {orgSettingsError ||
                          "Organization settings could not be loaded."}
                      </p>
                      {role === "TEAM_MEMBER" ||
                      orgSettingsError.toLowerCase().includes("role") ? (
                        <button
                          className="button button-primary"
                          onClick={() => void onOpenTasks()}
                          type="button"
                        >
                          Go to My Work →
                        </button>
                      ) : (
                        <button
                          className="button button-secondary"
                          onClick={() => setOrgSettingsRetry((retry) => retry + 1)}
                          type="button"
                        >
                          Try again
                        </button>
                      )}
                    </div>
                  ) : (
                    <>
                      {orgSettingsError && (
                        <p className="form-error" role="alert">
                          {orgSettingsError}
                        </p>
                      )}
                      <form
                        className="settings-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void saveOrganizationSettings();
                        }}
                      >
                        <label htmlFor="organization-name">
                          Organization name
                        </label>
                        <input
                          id="organization-name"
                          maxLength={120}
                          disabled={
                            !orgSettings.canManageSettings || orgSettingsSaving
                          }
                          onChange={(event) =>
                            setOrgSettingsName(event.target.value)
                          }
                          value={orgSettingsName}
                        />
                        <label htmlFor="organization-slug">Workspace slug</label>
                        <input
                          id="organization-slug"
                          readOnly
                          value={orgSettings.organization.slug}
                        />
                        <p className="form-note">
                          Status: {orgSettings.organization.status} · Created{" "}
                          {new Date(
                            orgSettings.organization.createdAt,
                          ).toLocaleDateString()}
                        </p>
                        {!orgSettings.canManageSettings && (
                          <p className="form-note">
                            Only the workspace owner can rename this organization.
                          </p>
                        )}
                        <div>
                          <button
                            className="button button-primary"
                            disabled={
                              !orgSettings.canManageSettings ||
                              orgSettingsSaving ||
                              !orgSettingsName.trim() ||
                              orgSettingsName.trim() ===
                                orgSettings.organization.name
                            }
                            type="submit"
                          >
                            {orgSettingsSaving ? "Saving…" : "Save changes"}
                          </button>
                        </div>
                      </form>
                    </>
                  )}
                </section>

                <section className="panel flow-panel" style={{ marginTop: 0 }}>
                  <div className="flow-panel-head">
                    <div>
                      <h2>Security &amp; Architecture Controls</h2>
                      <p>Active enterprise safeguards enforced by the Express API.</p>
                    </div>
                    <span className="module-pill module-tone-admin">
                      ENTERPRISE
                    </span>
                  </div>
                  <div className="profile-detail-grid">
                    <div className="profile-detail-item">
                      <span>Tenant Isolation</span>
                      <strong>Strict Row-Scoped · Cross-Tenant 404</strong>
                    </div>
                    <div className="profile-detail-item">
                      <span>Authentication</span>
                      <strong>JWT Access + Rotating HttpOnly Refresh</strong>
                    </div>
                    <div className="profile-detail-item">
                      <span>Concurrency Control</span>
                      <strong>Optimistic Versioning (HTTP 409)</strong>
                    </div>
                    <div className="profile-detail-item">
                      <span>Realtime &amp; Queues</span>
                      <strong>Redis Pub/Sub SSE + 4 BullMQ Workers</strong>
                    </div>
                  </div>
                </section>
              </div>
            </>
          ) : view === "audit" ? (
            <>
              <section className="panel portfolio-panel">
                <div className="panel-heading portfolio-heading">
                  <div>
                    <h2>Audit log</h2>
                    <p>
                      Recorded security and management activity for this
                      organization, newest first.
                    </p>
                  </div>
                  <span className="panel-kicker">
                    {auditLogs.length} events
                  </span>
                </div>
                {auditLoading ? (
                  <div className="task-detail-message" role="status">
                    Loading audit log…
                  </div>
                ) : auditError ? (
                  <div className="task-detail-message" role="alert">
                    <p>{auditError}</p>
                    {role === "TEAM_MEMBER" ||
                    auditError.toLowerCase().includes("role") ? (
                      <button
                        className="button button-primary"
                        onClick={() => void onOpenTasks()}
                        type="button"
                      >
                        Go to My Work →
                      </button>
                    ) : (
                      <button
                        className="button button-secondary"
                        onClick={() => setAuditRetry((retry) => retry + 1)}
                        type="button"
                      >
                        Try again
                      </button>
                    )}
                  </div>
                ) : auditLogs.length ? (
                  <div className="table-scroll">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>When</th>
                          <th>Actor</th>
                          <th>Action</th>
                          <th>Target</th>
                          <th>Request</th>
                        </tr>
                      </thead>
                      <tbody>
                        {auditLogs.map((log) => (
                          <tr key={log.id}>
                            <td>{new Date(log.createdAt).toLocaleString()}</td>
                            <td>
                              {log.actor ? (
                                <>
                                  <strong>{log.actor.name}</strong>
                                  <small>{log.actor.email}</small>
                                </>
                              ) : (
                                "System"
                              )}
                            </td>
                            <td>
                              <strong>{log.action}</strong>
                            </td>
                            <td>
                              {log.targetType}
                              {log.targetId ? (
                                <small>{log.targetId}</small>
                              ) : null}
                            </td>
                            <td>{log.requestId ?? "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <EmptyState
                    title="No audit events yet"
                    detail="Management and security activity for this organization will appear here."
                  />
                )}
              </section>
            </>
          ) : view === "overview" ? (
            <>
              <section className="stats-grid" aria-label="Workspace summary">
                <article className="stat-card">
                  <div className="stat-topline">
                    <span>Active projects</span>
                    <span className="stat-icon icon-projects">▣</span>
                  </div>
                  <strong className="stat-value">
                    {dashboard.summary.activeProjects}
                  </strong>
                  <div className="stat-bottom-row">
                    <span className="stat-note">
                      {dashboard.summary.totalProjects} total projects
                    </span>
                    <svg
                      aria-hidden="true"
                      className="stat-sparkline"
                      viewBox="0 0 72 26"
                    >
                      <path
                        d="M2 22 C 16 20, 22 10, 36 14 C 48 18, 56 6, 70 4"
                        fill="none"
                        stroke="#1769ff"
                        strokeLinecap="round"
                        strokeWidth="2.4"
                      />
                    </svg>
                  </div>
                </article>
                <article className="stat-card">
                  <div className="stat-topline">
                    <span>Tasks completed</span>
                    <span className="stat-icon icon-complete">✓</span>
                  </div>
                  <strong className="stat-value">
                    {dashboard.summary.completedTasks}
                  </strong>
                  <div className="stat-bottom-row">
                    <span className="stat-note">
                      {dashboard.summary.completedThisWeek} completed this week
                    </span>
                    <svg
                      aria-hidden="true"
                      className="stat-sparkline"
                      viewBox="0 0 72 26"
                    >
                      <path
                        d="M2 20 C 16 18, 26 22, 38 12 C 50 4, 60 12, 70 6"
                        fill="none"
                        stroke="#10b981"
                        strokeLinecap="round"
                        strokeWidth="2.4"
                      />
                    </svg>
                  </div>
                </article>
                <article className="stat-card">
                  <div className="stat-topline">
                    <span>Team members</span>
                    <span className="stat-icon icon-members">♙</span>
                  </div>
                  <strong className="stat-value">
                    {dashboard.summary.teamMembers}
                  </strong>
                  <div className="stat-bottom-row">
                    <span className="stat-note">Active in this workspace</span>
                    <svg
                      aria-hidden="true"
                      className="stat-sparkline"
                      viewBox="0 0 72 26"
                    >
                      <path
                        d="M2 18 C 18 16, 26 18, 40 12 C 52 8, 60 10, 70 4"
                        fill="none"
                        stroke="#f59e0b"
                        strokeLinecap="round"
                        strokeWidth="2.4"
                      />
                    </svg>
                  </div>
                </article>
                <article className="stat-card">
                  <div className="stat-topline">
                    <span>Overdue tasks</span>
                    <span className="stat-icon icon-overdue">◷</span>
                  </div>
                  <strong className="stat-value">
                    {dashboard.summary.overdueTasks.toString().padStart(2, "0")}
                  </strong>
                  <div className="stat-bottom-row">
                    <span className="stat-note">Needs attention</span>
                    <svg
                      aria-hidden="true"
                      className="stat-sparkline"
                      viewBox="0 0 72 26"
                    >
                      <path
                        d="M2 8 C 16 12, 28 20, 42 18 C 54 16, 62 12, 70 15"
                        fill="none"
                        stroke="#f04452"
                        strokeLinecap="round"
                        strokeWidth="2.4"
                      />
                    </svg>
                  </div>
                </article>
              </section>

              <div className="overview-workspace-grid">
                <div className="overview-main-column">

              <div className="content-grid">
                <section className="panel progress-panel" id="projects">
                  <div className="panel-heading">
                    <div>
                      <h2>Project progress</h2>
                      <p>Track progress across your active projects</p>
                    </div>
                    <button
                      className="text-link"
                      onClick={() => void onOpenProjects()}
                      type="button"
                    >
                      View all <span aria-hidden="true">↗</span>
                    </button>
                  </div>
                  {dashboard.projectProgress.length ? (
                    <div className="progress-list">
                      {dashboard.projectProgress.map((project, index) => (
                        <article className="progress-item" key={project.id}>
                          <span
                            className={`project-initial project-color-${index % 3}`}
                          >
                            {initials(project.name).slice(0, 3) || "PRJ"}
                          </span>
                          <div className="progress-main">
                            <div className="progress-title">
                              <strong>{project.name}</strong>
                              <b>{project.progress}%</b>
                            </div>
                            <div className="progress-meta">
                              <span>
                                {project.completedTasks}/{project.totalTasks}{" "}
                                tasks completed
                              </span>
                              <span>
                                {project.dueDate
                                  ? `Due ${dateLabel(project.dueDate)}`
                                  : statusLabel(project.status)}
                              </span>
                            </div>
                            <div
                              aria-label={`${project.progress}% complete`}
                              className="progress-track"
                            >
                              <span style={{ width: `${project.progress}%` }} />
                            </div>
                          </div>
                        </article>
                      ))}
                    </div>
                  ) : (
                    <EmptyState
                      title="No projects yet"
                      detail="Projects you can access will appear here."
                    />
                  )}
                </section>

                <section className="panel task-overview-panel">
                  <div className="panel-heading">
                    <div>
                      <h2>Task overview</h2>
                      <p>Current task distribution</p>
                    </div>
                    <span className="panel-kicker">
                      {dashboard.summary.totalTasks} total
                    </span>
                  </div>
                  <div className="donut-layout">
                    <div
                      aria-label={`Task status chart: ${dashboard.summary.totalTasks} tasks`}
                      className="donut-chart"
                      style={chartStyle}
                    >
                      <div className="donut-center">
                        <strong>{dashboard.summary.totalTasks}</strong>
                        <span>Total tasks</span>
                      </div>
                    </div>
                    <div className="chart-legend">
                      <LegendRow
                        label="Completed"
                        color="green"
                        count={completedCount}
                      />
                      <LegendRow
                        label="In progress"
                        color="purple"
                        count={inProgressCount}
                      />
                      <LegendRow
                        label="To do"
                        color="orange"
                        count={todoCount}
                      />
                      <LegendRow
                        label="Overdue"
                        color="slate"
                        count={dashboard.summary.overdueTasks}
                      />
                    </div>
                  </div>
                </section>
              </div>

              <div className="content-grid lower-grid">
                <section
                  className="panel recent-projects-panel"
                  id="recent-projects"
                >
                  <div className="panel-heading">
                    <div>
                      <h2>Recent projects</h2>
                      <p>Your team&apos;s latest work</p>
                    </div>
                    <span className="panel-kicker">
                      {dashboard.summary.totalProjects} total
                    </span>
                  </div>
                  {filteredDashboardProjects.length ? (
                    <div className="table-scroll">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Project</th>
                            <th>Owner</th>
                            <th>Progress</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredDashboardProjects.map((project) => (
                            <tr key={project.id}>
                              <td>
                                <strong>{project.name}</strong>
                                <small>{project.totalTasks} tasks</small>
                              </td>
                              <td>{project.ownerName}</td>
                              <td>
                                <div className="table-progress">
                                  <span>{project.progress}%</span>
                                  <i>
                                    <b
                                      style={{ width: `${project.progress}%` }}
                                    />
                                  </i>
                                </div>
                              </td>
                              <td>
                                <span
                                  className={`status-badge ${statusTone(project.status)}`}
                                >
                                  {statusLabel(project.status)}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <EmptyState
                      title="No matching projects"
                      detail="Try a different search, or create a task in an available project."
                    />
                  )}
                </section>

                <section className="panel activity-panel" id="activity">
                  <div className="panel-heading">
                    <div>
                      <h2>Recent activity</h2>
                      <p>Latest workspace updates</p>
                    </div>
                    <span className="panel-kicker">
                      Live from activity history
                    </span>
                  </div>
                  {dashboard.recentActivity.length ? (
                    <div className="activity-list">
                      {dashboard.recentActivity.map((item, index) => (
                        <article className="activity-item" key={item.id}>
                          <span
                            className={`avatar activity-avatar avatar-tone-${index % 3}`}
                          >
                            {initials(item.actorName)}
                          </span>
                          <p>
                            <strong>{item.actorName}</strong>{" "}
                            {activityText(item)}{" "}
                            <b>{item.taskTitle ?? item.projectName}</b>
                            <span className="activity-time">
                              {relativeTime(item.createdAt)}
                            </span>
                          </p>
                        </article>
                      ))}
                    </div>
                  ) : (
                    <EmptyState
                      title="Nothing new yet"
                      detail="Project and task updates will show here."
                    />
                  )}
                </section>
              </div>

              <section className="panel tasks-panel" id="my-work">
                <div className="panel-heading">
                  <div>
                    <h2>Recent tasks</h2>
                    <p>Update task status without leaving your overview.</p>
                  </div>
                  <span className="panel-kicker">
                    Showing {filteredTasks.length}
                  </span>
                </div>
                {filteredTasks.length ? (
                  <div className="table-scroll">
                    <table className="data-table task-data-table">
                      <thead>
                        <tr>
                          <th>Task</th>
                          <th>Project</th>
                          <th>Assignee</th>
                          <th>Due date</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredTasks.map((task) => (
                          <tr key={task.id}>
                            <td>
                              <button
                                className="task-title-link"
                                onClick={() => setTaskDetailTarget(task)}
                                type="button"
                              >
                                {task.title}
                              </button>
                              <small>
                                {task.priority.toLowerCase()} priority
                              </small>
                            </td>
                            <td>{task.project.name}</td>
                            <td>{task.assignee?.name ?? "Unassigned"}</td>
                            <td>{dateLabel(task.dueDate)}</td>
                            <td>
                              <label className="status-select-label">
                                <span
                                  className={`status-dot ${statusTone(task.status)}`}
                                />
                                <select
                                  aria-label={`Change status for ${task.title}`}
                                  onChange={(event) =>
                                    void changeTaskStatus(
                                      task,
                                      event.target.value,
                                    )
                                  }
                                  value={task.status}
                                >
                                  <option value="TODO">To do</option>
                                  <option value="IN_PROGRESS">
                                    In progress
                                  </option>
                                  <option value="IN_REVIEW">In review</option>
                                  <option value="BLOCKED">Blocked</option>
                                  <option value="DONE">Completed</option>
                                </select>
                              </label>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <EmptyState
                    title={
                      query || onlyOverdue
                        ? "No tasks match these filters"
                        : "No tasks yet"
                    }
                    detail="Create a task from one of your accessible projects to get started."
                  />
                )}
              </section>
                </div>

                <aside className="overview-rail" aria-label="Workspace quick tools">
                  <section className="panel mini-calendar-panel">
                    <div className="mini-calendar-head">
                      <h3>{miniCalMonthLabel}</h3>
                      <span className="module-pill module-tone-calendar">
                        Today {miniCalToday}
                      </span>
                    </div>
                    <div className="mini-calendar-grid">
                      {["S", "M", "T", "W", "T", "F", "S"].map((d, idx) => (
                        <span className="mini-calendar-dow" key={`${d}-${idx}`}>
                          {d}
                        </span>
                      ))}
                      {miniCalCells.map((day, idx) => (
                        <span
                          className={`mini-calendar-day${day === miniCalToday ? " is-today" : ""}`}
                          key={`cal-${idx}`}
                        >
                          {day ?? ""}
                        </span>
                      ))}
                    </div>
                    <button
                      className="button button-secondary mini-calendar-link"
                      onClick={() => void onOpenCalendar()}
                      type="button"
                    >
                      View Full Calendar →
                    </button>
                  </section>

                  <section className="panel quick-actions-panel">
                    <h3>Quick Actions</h3>
                    <div className="quick-actions-grid">
                      <button
                        className="quick-action-tile qa-blue"
                        onClick={() => void onOpenProjects()}
                        type="button"
                      >
                        <span className="quick-action-icon" aria-hidden="true">
                          ▣
                        </span>
                        <span>Projects</span>
                      </button>
                      <button
                        className="quick-action-tile qa-teal"
                        onClick={() => setShowTaskForm(true)}
                        type="button"
                      >
                        <span className="quick-action-icon" aria-hidden="true">
                          ＋
                        </span>
                        <span>Add Task</span>
                      </button>
                      <button
                        className="quick-action-tile qa-amber"
                        onClick={() => void onOpenMembers()}
                        type="button"
                      >
                        <span className="quick-action-icon" aria-hidden="true">
                          ♙
                        </span>
                        <span>Team</span>
                      </button>
                      <button
                        className="quick-action-tile qa-violet"
                        onClick={() => void onOpenCalendar()}
                        type="button"
                      >
                        <span className="quick-action-icon" aria-hidden="true">
                          ◷
                        </span>
                        <span>Calendar</span>
                      </button>
                    </div>
                  </section>

                  <section className="productivity-callout">
                    <h3>Boost your productivity</h3>
                    <p>
                      {role === "TEAM_MEMBER"
                        ? "Stay on top of your assigned tasks, comments, and upcoming due dates."
                        : "Track cycle time, team workload, and delivery health in real time."}
                    </p>
                    <button
                      onClick={() =>
                        void (role === "TEAM_MEMBER"
                          ? onOpenTasks()
                          : onOpenAnalytics())
                      }
                      type="button"
                    >
                      {role === "TEAM_MEMBER"
                        ? "Open My Work →"
                        : "Explore Analytics →"}
                    </button>
                  </section>
                </aside>
              </div>

              <footer className="page-footer">
                <span>
                  WorkSphere <i>·</i> Project work, in good company.
                </span>
                <span>
                  Connected workspace <i>·</i> {dashboard.organization.name}
                </span>
              </footer>
            </>
          ) : view === "reports" ? (
            <>
              <section
                className="stats-grid portfolio-stats"
                aria-label="Export summary"
              >
                <PortfolioStat
                  label="Export jobs"
                  count={exportJobs.length}
                  tone="violet"
                />
                <PortfolioStat
                  label="Completed"
                  count={
                    exportJobs.filter((job) => job.status === "COMPLETED")
                      .length
                  }
                  tone="green"
                />
                <PortfolioStat
                  label="Processing"
                  count={
                    exportJobs.filter(
                      (job) =>
                        job.status === "PENDING" || job.status === "PROCESSING",
                    ).length
                  }
                  tone="amber"
                />
                <PortfolioStat
                  label="Failed"
                  count={
                    exportJobs.filter((job) => job.status === "FAILED").length
                  }
                  tone="blue"
                />
              </section>

              {exportNotice && (
                <p className="task-detail-notice" role="status">
                  {exportNotice}
                </p>
              )}
              {exportError && (
                <p className="form-error" role="alert">
                  {exportError}
                </p>
              )}

              {showExportForm && (
                <section className="panel portfolio-panel">
                  <div className="panel-heading portfolio-heading">
                    <div>
                      <h2>New export</h2>
                      <p>
                        Exports are scoped to projects you can access and expire
                        after 30 days.
                      </p>
                    </div>
                  </div>
                  <form className="task-form" onSubmit={submitExport}>
                    <div className="form-row">
                      <div>
                        <label htmlFor="export-type">Export type</label>
                        <select
                          id="export-type"
                          onChange={(event) =>
                            setExportType(event.target.value)
                          }
                          value={exportType}
                        >
                          <option value="TASKS">Tasks</option>
                          <option value="ACTIVITY">Activity</option>
                        </select>
                      </div>
                      <div>
                        <label htmlFor="export-format">Format</label>
                        <select
                          id="export-format"
                          onChange={(event) =>
                            setExportFormat(event.target.value)
                          }
                          value={exportFormat}
                        >
                          <option value="CSV">CSV</option>
                          <option value="JSON">JSON</option>
                        </select>
                      </div>
                    </div>
                    <div className="form-row">
                      <div>
                        <label htmlFor="export-project">Project</label>
                        <select
                          id="export-project"
                          onChange={(event) =>
                            setExportProjectId(event.target.value)
                          }
                          value={exportProjectId}
                        >
                          <option value="">All accessible projects</option>
                          {projects.map((project) => (
                            <option key={project.id} value={project.id}>
                              {project.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="export-status">
                          Task status{" "}
                          <span className="optional-label">tasks only</span>
                        </label>
                        <select
                          id="export-status"
                          onChange={(event) =>
                            setExportStatus(event.target.value)
                          }
                          value={exportStatus}
                        >
                          <option value="">Any status</option>
                          {taskStatuses.map((status) => (
                            <option key={status} value={status}>
                              {statusLabel(status)}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    <div className="form-row">
                      <div>
                        <label htmlFor="export-date-from">
                          From date{" "}
                          <span className="optional-label">optional</span>
                        </label>
                        <input
                          id="export-date-from"
                          onChange={(event) =>
                            setExportDateFrom(event.target.value)
                          }
                          type="date"
                          value={exportDateFrom}
                        />
                      </div>
                      <div>
                        <label htmlFor="export-date-to">
                          To date{" "}
                          <span className="optional-label">optional</span>
                        </label>
                        <input
                          id="export-date-to"
                          onChange={(event) =>
                            setExportDateTo(event.target.value)
                          }
                          type="date"
                          value={exportDateTo}
                        />
                      </div>
                    </div>
                    <div className="modal-actions">
                      <button
                        className="button button-secondary"
                        disabled={exportSubmitting}
                        onClick={() => {
                          setShowExportForm(false);
                          resetExportForm();
                        }}
                        type="button"
                      >
                        Cancel
                      </button>
                      <button
                        className="button button-primary"
                        disabled={exportSubmitting}
                        type="submit"
                      >
                        {exportSubmitting ? "Queuing…" : "Create export"}
                      </button>
                    </div>
                  </form>
                </section>
              )}

              <section className="panel portfolio-panel">
                <div className="panel-heading portfolio-heading">
                  <div>
                    <h2>Export history</h2>
                    <p>CSV and JSON downloads generated for this workspace.</p>
                  </div>
                  <span className="panel-kicker">{exportJobs.length} jobs</span>
                </div>
                {exportsLoading ? (
                  <div className="task-detail-message" role="status">
                    Loading exports…
                  </div>
                ) : exportsError ? (
                  <div className="task-detail-message" role="alert">
                    <p>{exportsError}</p>
                    {role === "TEAM_MEMBER" ||
                    exportsError.toLowerCase().includes("role") ? (
                      <button
                        className="button button-primary"
                        onClick={() => void onOpenTasks()}
                        type="button"
                      >
                        Go to My Work →
                      </button>
                    ) : (
                      <button
                        className="button button-secondary"
                        onClick={() => setExportsRetry((retry) => retry + 1)}
                        type="button"
                      >
                        Try again
                      </button>
                    )}
                  </div>
                ) : exportJobs.length ? (
                  <ul className="project-members-list">
                    {exportJobs.map((job) => (
                      <li
                        className="project-member-row workflow-row"
                        key={job.id}
                      >
                        <span
                          aria-hidden="true"
                          className="task-comment-avatar"
                        >
                          ↧
                        </span>
                        <div className="project-member-main">
                          <strong>
                            {displayRole(job.type)} · {job.format}
                          </strong>
                          <small>
                            {job.fileName ?? "Generating…"} ·{" "}
                            {job.sizeBytes !== null
                              ? formatFileSize(job.sizeBytes)
                              : "—"}{" "}
                            · requested by {job.requestedBy.name} ·{" "}
                            {relativeTime(job.createdAt)}
                            {job.error ? ` · ${job.error}` : ""}
                          </small>
                        </div>
                        <span
                          className={`status-badge ${statusTone(job.status)}`}
                        >
                          {displayRole(job.status)}
                        </span>
                        <div className="project-row-actions">
                          {job.status === "COMPLETED" && (
                            <button
                              className="button button-secondary project-action-button"
                              disabled={exportActionId === job.id}
                              onClick={() => void downloadSelectedExport(job)}
                              type="button"
                            >
                              {exportActionId === job.id
                                ? "Downloading…"
                                : "Download"}
                            </button>
                          )}
                          <button
                            className="button button-secondary project-action-button is-danger"
                            disabled={exportActionId === job.id}
                            onClick={() => void deleteSelectedExport(job)}
                            type="button"
                          >
                            Delete
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState
                    title="No exports yet"
                    detail="Create a CSV or JSON export of tasks or activity."
                  />
                )}
              </section>

              <footer className="page-footer">
                <span>
                  WorkSphere <i>·</i> Project work, in good company.
                </span>
                <span>
                  Connected workspace <i>·</i> {dashboard.organization.name}
                </span>
              </footer>
            </>
          ) : view === "integrations" ? (
            <>
              <section
                className="stats-grid portfolio-stats"
                aria-label="Integration summary"
              >
                <PortfolioStat
                  label="Webhooks"
                  count={webhooks.length}
                  tone="violet"
                />
                <PortfolioStat
                  label="Enabled"
                  count={webhooks.filter((webhook) => webhook.enabled).length}
                  tone="green"
                />
                <PortfolioStat
                  label="Deliveries"
                  count={webhookDeliveries.length}
                  tone="blue"
                />
                <PortfolioStat
                  label="Sent"
                  count={
                    webhookDeliveries.filter(
                      (delivery) => delivery.status === "SENT",
                    ).length
                  }
                  tone="amber"
                />
              </section>

              <section className="panel flow-panel" aria-label="Webhook delivery flow">
                <div className="flow-panel-head">
                  <div>
                    <h2>Signed Webhook Delivery Pipeline</h2>
                    <p>How outbound events are encrypted, signed, and delivered safely.</p>
                  </div>
                  <span className="module-pill module-tone-admin">HMAC-SHA256</span>
                </div>
                <div className="flow-diagram">
                  <div className="flow-node">
                    <span className="flow-step-tag">01 · Trigger</span>
                    <strong>Workspace Event</strong>
                    <small>Task, project, or milestone mutation</small>
                  </div>
                  <span className="flow-arrow" aria-hidden="true">→</span>
                  <div className="flow-node flow-violet">
                    <span className="flow-step-tag">02 · Security</span>
                    <strong>AES-256-GCM Secret</strong>
                    <small>Encrypted endpoint secret &amp; HMAC signature</small>
                  </div>
                  <span className="flow-arrow" aria-hidden="true">→</span>
                  <div className="flow-node flow-cyan">
                    <span className="flow-step-tag">03 · Queue</span>
                    <strong>BullMQ Worker</strong>
                    <small>Async delivery with backoff &amp; retries</small>
                  </div>
                  <span className="flow-arrow" aria-hidden="true">→</span>
                  <div className="flow-node flow-teal">
                    <span className="flow-step-tag">04 · Result</span>
                    <strong>Delivery Log</strong>
                    <small>{webhookDeliveries.filter((d) => d.status === "SENT").length} sent deliveries recorded</small>
                  </div>
                </div>
              </section>

              {integrationNotice && (
                <p className="task-detail-notice" role="status">
                  {integrationNotice}
                </p>
              )}
              {integrationError && (
                <p className="form-error" role="alert">
                  {integrationError}
                </p>
              )}
              {lastWebhookSecret && (
                <div className="invite-link-box">
                  <label htmlFor="webhook-signing-secret">
                    Webhook signing secret — shown once
                  </label>
                  <div className="invite-link-row">
                    <input
                      id="webhook-signing-secret"
                      readOnly
                      value={lastWebhookSecret}
                    />
                    <button
                      className="button button-secondary"
                      onClick={() => {
                        void navigator.clipboard
                          ?.writeText(lastWebhookSecret)
                          .then(() => setWebhookSecretCopied(true))
                          .catch(() => setWebhookSecretCopied(false));
                      }}
                      type="button"
                    >
                      {webhookSecretCopied ? "Copied" : "Copy secret"}
                    </button>
                    <button
                      className="button button-secondary"
                      onClick={() => {
                        setLastWebhookSecret("");
                        setWebhookSecretCopied(false);
                      }}
                      type="button"
                    >
                      Done
                    </button>
                  </div>
                  <p className="form-note">
                    Verify requests with HMAC-SHA256 over `timestamp.body` using
                    this secret.
                  </p>
                </div>
              )}

              {showWebhookForm && workflowsCanManage && (
                <section className="panel portfolio-panel">
                  <div className="panel-heading portfolio-heading">
                    <div>
                      <h2>New webhook</h2>
                      <p>
                        Send signed event payloads to an external HTTPS
                        endpoint.
                      </p>
                    </div>
                  </div>
                  <form className="task-form" onSubmit={submitWebhook}>
                    <label htmlFor="webhook-name">Name</label>
                    <input
                      id="webhook-name"
                      maxLength={120}
                      onChange={(event) => setWebhookName(event.target.value)}
                      placeholder="e.g. CRM sync"
                      required
                      value={webhookName}
                    />
                    <label htmlFor="webhook-url">Endpoint URL</label>
                    <input
                      id="webhook-url"
                      onChange={(event) => setWebhookUrl(event.target.value)}
                      placeholder="https://example.com/webhooks/workpipeline"
                      required
                      type="url"
                      value={webhookUrl}
                    />
                    <label>
                      <input
                        checked={webhookEnabled}
                        onChange={(event) =>
                          setWebhookEnabled(event.target.checked)
                        }
                        type="checkbox"
                      />{" "}
                      Enabled
                    </label>
                    <span className="team-member-picker-label">Events</span>
                    <div className="webhook-events-picker">
                      {[
                        "TASK_CREATED",
                        "TASK_UPDATED",
                        "TASK_STATUS_CHANGED",
                        "TASK_ASSIGNED",
                        "TASK_COMPLETED",
                        "TASK_BULK_UPDATED",
                        "TASK_COMMENT_ADDED",
                        "ATTACHMENT_ADDED",
                        "ATTACHMENT_DELETED",
                        "MILESTONE_CREATED",
                        "MILESTONE_UPDATED",
                        "PROJECT_UPDATED",
                      ].map((eventType) => (
                        <label
                          className="team-member-option"
                          htmlFor={`webhook-event-${eventType}`}
                          key={eventType}
                        >
                          <input
                            aria-label={`Subscribe to ${displayRole(eventType)} events`}
                            checked={webhookEvents.includes(eventType)}
                            id={`webhook-event-${eventType}`}
                            onChange={(event) =>
                              setWebhookEvents((selected) =>
                                event.target.checked
                                  ? [...selected, eventType]
                                  : selected.filter(
                                      (item) => item !== eventType,
                                    ),
                              )
                            }
                            type="checkbox"
                          />
                          <span>
                            <strong>{displayRole(eventType)}</strong>
                          </span>
                        </label>
                      ))}
                    </div>
                    <div className="modal-actions">
                      <button
                        className="button button-secondary"
                        disabled={webhookSubmitting}
                        onClick={() => {
                          setShowWebhookForm(false);
                          resetWebhookForm();
                        }}
                        type="button"
                      >
                        Cancel
                      </button>
                      <button
                        className="button button-primary"
                        disabled={
                          webhookSubmitting || webhookEvents.length === 0
                        }
                        type="submit"
                      >
                        {webhookSubmitting ? "Creating…" : "Create webhook"}
                      </button>
                    </div>
                  </form>
                </section>
              )}

              {integrationsLoading ? (
                <section className="panel">
                  <div className="task-detail-message" role="status">
                    Loading integrations…
                  </div>
                </section>
              ) : integrationsError ? (
                <section className="panel">
                  <div className="task-detail-message" role="alert">
                    <p>{integrationsError}</p>
                    {role === "TEAM_MEMBER" ||
                    integrationsError.toLowerCase().includes("role") ? (
                      <button
                        className="button button-primary"
                        onClick={() => void onOpenTasks()}
                        type="button"
                      >
                        Go to My Work →
                      </button>
                    ) : (
                      <button
                        className="button button-secondary"
                        onClick={() => setIntegrationsRetry((retry) => retry + 1)}
                        type="button"
                      >
                        Try again
                      </button>
                    )}
                  </div>
                </section>
              ) : (
                <>
                  <section className="panel portfolio-panel">
                    <div className="panel-heading portfolio-heading">
                      <div>
                        <h2>Webhook endpoints</h2>
                        <p>Signed outbound event deliveries with retries.</p>
                      </div>
                      <span className="panel-kicker">
                        {webhooks.length} endpoints
                      </span>
                    </div>
                    {webhooks.length ? (
                      <ul className="project-members-list">
                        {webhooks.map((webhook) => (
                          <li
                            className="project-member-row workflow-row"
                            key={webhook.id}
                          >
                            <span
                              aria-hidden="true"
                              className="task-comment-avatar"
                            >
                              ↗
                            </span>
                            <div className="project-member-main">
                              <strong>{webhook.name}</strong>
                              <small>
                                {webhook.url} ·{" "}
                                {webhook.events
                                  .map((eventType) => displayRole(eventType))
                                  .join(", ")}{" "}
                                · {webhook.counts.deliveries} deliveries
                              </small>
                            </div>
                            <span
                              className={`status-badge ${webhook.enabled ? "green" : "slate"}`}
                            >
                              {webhook.enabled ? "Enabled" : "Disabled"}
                            </span>
                            {workflowsCanManage && (
                              <div className="project-row-actions">
                                <button
                                  className="button button-secondary project-action-button"
                                  disabled={webhookActionId === webhook.id}
                                  onClick={() =>
                                    void testSelectedWebhook(webhook)
                                  }
                                  type="button"
                                >
                                  Test
                                </button>
                                <button
                                  className="button button-secondary project-action-button"
                                  disabled={webhookActionId === webhook.id}
                                  onClick={() =>
                                    void toggleWebhookEnabled(webhook)
                                  }
                                  type="button"
                                >
                                  {webhook.enabled ? "Disable" : "Enable"}
                                </button>
                                <button
                                  className="button button-secondary project-action-button is-danger"
                                  disabled={webhookActionId === webhook.id}
                                  onClick={() =>
                                    void deleteSelectedWebhook(webhook)
                                  }
                                  type="button"
                                >
                                  Delete
                                </button>
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <EmptyState
                        title="No webhooks yet"
                        detail={
                          workflowsCanManage
                            ? "Create a webhook to send signed task and project events externally."
                            : "Webhook endpoints will appear here."
                        }
                      />
                    )}
                  </section>

                  <section className="panel portfolio-panel">
                    <div className="panel-heading portfolio-heading">
                      <div>
                        <h2>Deliveries</h2>
                        <p>Recent webhook attempts, responses, and errors.</p>
                      </div>
                      <span className="panel-kicker">
                        {webhookDeliveries.length} deliveries
                      </span>
                    </div>
                    {webhookDeliveries.length ? (
                      <ul className="project-members-list">
                        {webhookDeliveries.map((delivery) => (
                          <li
                            className="project-member-row workflow-row"
                            key={delivery.id}
                          >
                            <span
                              aria-hidden="true"
                              className="task-comment-avatar"
                            >
                              ↗
                            </span>
                            <div className="project-member-main">
                              <strong>
                                {delivery.endpoint.name} —{" "}
                                {displayRole(delivery.eventType)}
                              </strong>
                              <small>
                                {delivery.attempts} attempts
                                {delivery.responseStatus
                                  ? ` · HTTP ${delivery.responseStatus}`
                                  : ""}{" "}
                                · {relativeTime(delivery.createdAt)}
                                {delivery.lastError
                                  ? ` · ${delivery.lastError}`
                                  : ""}
                              </small>
                            </div>
                            <span
                              className={`status-badge ${statusTone(delivery.status)}`}
                            >
                              {displayRole(delivery.status)}
                            </span>
                            {workflowsCanManage &&
                              (delivery.status === "FAILED" ||
                                delivery.status === "DEAD" ||
                                delivery.status === "PENDING") && (
                                <button
                                  className="button button-secondary project-action-button"
                                  disabled={webhookActionId === delivery.id}
                                  onClick={() =>
                                    void retrySelectedWebhookDelivery(delivery)
                                  }
                                  type="button"
                                >
                                  {webhookActionId === delivery.id
                                    ? "Queuing…"
                                    : "Retry"}
                                </button>
                              )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <EmptyState
                        title="No deliveries yet"
                        detail="Matching events and test pings will appear here."
                      />
                    )}
                  </section>
                </>
              )}

              <footer className="page-footer">
                <span>
                  WorkSphere <i>·</i> Project work, in good company.
                </span>
                <span>
                  Connected workspace <i>·</i> {dashboard.organization.name}
                </span>
              </footer>
            </>
          ) : view === "automations" ? (
            <>
              <section
                className="stats-grid portfolio-stats"
                aria-label="Automation summary"
              >
                <PortfolioStat
                  label="Rules"
                  count={workflows.length}
                  tone="violet"
                />
                <PortfolioStat
                  label="Enabled"
                  count={
                    workflows.filter((workflow) => workflow.enabled).length
                  }
                  tone="green"
                />
                <PortfolioStat
                  label="Executions"
                  count={workflowExecutions.length}
                  tone="blue"
                />
                <PortfolioStat
                  label="Failed / dead"
                  count={
                    workflowExecutions.filter(
                      (execution) =>
                        execution.status === "FAILED" ||
                        execution.status === "DEAD",
                    ).length
                  }
                  tone="amber"
                />
              </section>

              <section className="panel flow-panel" aria-label="Workflow automation pipeline">
                <div className="flow-panel-head">
                  <div>
                    <h2>Automation Execution Flowchart</h2>
                    <p>Event-driven rule evaluation and retry-safe BullMQ processing.</p>
                  </div>
                  <span className="module-pill module-tone-tasks">
                    {workflows.filter((w) => w.enabled).length} Active Rules
                  </span>
                </div>
                <div className="flow-diagram">
                  <div className="flow-node">
                    <span className="flow-step-tag">01 · Event</span>
                    <strong>Domain Event</strong>
                    <small>Task status or milestone update</small>
                    <span className="flow-metric">{workflows.length} rules</span>
                  </div>
                  <span className="flow-arrow" aria-hidden="true">→</span>
                  <div className="flow-node flow-violet">
                    <span className="flow-step-tag">02 · Match</span>
                    <strong>Condition Check</strong>
                    <small>Priority, status, or project filter</small>
                    <span className="flow-metric">{workflows.filter((w) => w.enabled).length} enabled</span>
                  </div>
                  <span className="flow-arrow" aria-hidden="true">→</span>
                  <div className="flow-node flow-cyan">
                    <span className="flow-step-tag">03 · Enqueue</span>
                    <strong>Workflow Worker</strong>
                    <small>Durable execution row + BullMQ job</small>
                    <span className="flow-metric">{workflowExecutions.length} runs</span>
                  </div>
                  <span className="flow-arrow" aria-hidden="true">→</span>
                  <div className="flow-node flow-teal">
                    <span className="flow-step-tag">04 · Action</span>
                    <strong>Automated Action</strong>
                    <small>Assign, notify, or update status</small>
                    <span className="flow-metric">
                      {workflowExecutions.filter((e) => e.status === "COMPLETED").length} ok
                    </span>
                  </div>
                </div>
              </section>

              {workflowNotice && (
                <p className="task-detail-notice" role="status">
                  {workflowNotice}
                </p>
              )}
              {workflowError && (
                <p className="form-error" role="alert">
                  {workflowError}
                </p>
              )}

              {workflowsLoading ? (
                <section className="panel">
                  <div className="task-detail-message" role="status">
                    Loading automations…
                  </div>
                </section>
              ) : workflowsError ? (
                <section className="panel">
                  <div className="task-detail-message" role="alert">
                    <p>{workflowsError}</p>
                    {role === "TEAM_MEMBER" ||
                    workflowsError.toLowerCase().includes("role") ? (
                      <button
                        className="button button-primary"
                        onClick={() => void onOpenTasks()}
                        type="button"
                      >
                        Go to My Work →
                      </button>
                    ) : (
                      <button
                        className="button button-secondary"
                        onClick={() => setWorkflowsRetry((retry) => retry + 1)}
                        type="button"
                      >
                        Try again
                      </button>
                    )}
                  </div>
                </section>
              ) : (
                <>
                  <section className="panel portfolio-panel">
                    <div className="panel-heading portfolio-heading">
                      <div>
                        <h2>Workflow rules</h2>
                        <p>
                          Event triggers with conditions and actions for task,
                          milestone, and project changes.
                        </p>
                      </div>
                      <span className="panel-kicker">
                        {workflows.length} rules
                      </span>
                    </div>
                    {workflows.length ? (
                      <ul className="project-members-list">
                        {workflows.map((workflow) => (
                          <li
                            className="project-member-row workflow-row"
                            key={workflow.id}
                          >
                            <span
                              aria-hidden="true"
                              className="task-comment-avatar"
                            >
                              ϟ
                            </span>
                            <div className="project-member-main">
                              <strong>{workflow.name}</strong>
                              <small>
                                {displayRole(workflow.event)} ·{" "}
                                {Object.keys(workflow.conditions).length}{" "}
                                conditions ·{" "}
                                {workflow.actions
                                  .map((action) => displayRole(action.type))
                                  .join(", ")}{" "}
                                · {workflow.counts.executions} executions · by{" "}
                                {workflow.createdBy.name}
                              </small>
                            </div>
                            <span
                              className={`status-badge ${workflow.enabled ? "green" : "slate"}`}
                            >
                              {workflow.enabled ? "Enabled" : "Disabled"}
                            </span>
                            {workflowsCanManage && (
                              <div className="project-row-actions">
                                <button
                                  className="button button-secondary project-action-button"
                                  onClick={() => openEditWorkflow(workflow)}
                                  type="button"
                                >
                                  Edit
                                </button>
                                <button
                                  className="button button-secondary project-action-button is-danger"
                                  disabled={workflowActionId === workflow.id}
                                  onClick={() =>
                                    void deleteSelectedWorkflow(workflow)
                                  }
                                  type="button"
                                >
                                  {workflowActionId === workflow.id
                                    ? "Deleting…"
                                    : "Delete"}
                                </button>
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <EmptyState
                        title="No workflow rules yet"
                        detail={
                          workflowsCanManage
                            ? "Create a rule to automate assignments, priorities, statuses, and notifications."
                            : "Workflow rules will appear here."
                        }
                      />
                    )}
                  </section>

                  <section className="panel portfolio-panel">
                    <div className="panel-heading portfolio-heading">
                      <div>
                        <h2>Executions</h2>
                        <p>
                          Recent rule runs with attempts, errors, and results.
                        </p>
                      </div>
                      <span className="panel-kicker">
                        {workflowExecutions.length} executions
                      </span>
                    </div>
                    {workflowExecutions.length ? (
                      <>
                        <ul className="project-members-list">
                          {workflowExecutions.map((execution) => (
                            <li
                              className={`project-member-row workflow-row${selectedWorkflowExecution?.id === execution.id ? " is-selected-row" : ""}`}
                              key={execution.id}
                            >
                              <span
                                aria-hidden="true"
                                className="task-comment-avatar"
                              >
                                ϟ
                              </span>
                              <button
                                className="workflow-execution-main"
                                onClick={() =>
                                  setSelectedExecutionId(execution.id)
                                }
                                type="button"
                              >
                                <strong>{execution.rule.name}</strong>
                                <small>
                                  {displayRole(execution.event)} ·{" "}
                                  {execution.attempts} attempts ·{" "}
                                  {relativeTime(execution.createdAt)}
                                  {execution.lastError
                                    ? ` · ${execution.lastError}`
                                    : ""}
                                </small>
                              </button>
                              <span
                                className={`status-badge ${statusTone(execution.status)}`}
                              >
                                {displayRole(execution.status)}
                              </span>
                              {workflowsCanManage &&
                                (execution.status === "FAILED" ||
                                  execution.status === "DEAD" ||
                                  execution.status === "PENDING") && (
                                  <button
                                    className="button button-secondary project-action-button"
                                    disabled={workflowActionId === execution.id}
                                    onClick={() =>
                                      void retrySelectedWorkflowExecution(
                                        execution,
                                      )
                                    }
                                    type="button"
                                  >
                                    {workflowActionId === execution.id
                                      ? "Queuing…"
                                      : "Retry"}
                                  </button>
                                )}
                            </li>
                          ))}
                        </ul>
                        {selectedWorkflowExecution && (
                          <div className="workflow-execution-detail">
                            <h3>
                              {selectedWorkflowExecution.rule.name} —{" "}
                              {displayRole(selectedWorkflowExecution.status)}
                            </h3>
                            <p>
                              {displayRole(selectedWorkflowExecution.event)} ·{" "}
                              {selectedWorkflowExecution.sourceType} #
                              {selectedWorkflowExecution.sourceId} ·{" "}
                              {selectedWorkflowExecution.attempts} attempts
                            </p>
                            <div className="workflow-json-grid">
                              <div>
                                <h4>Payload</h4>
                                <pre>
                                  {JSON.stringify(
                                    selectedWorkflowExecution.payload,
                                    null,
                                    2,
                                  )}
                                </pre>
                              </div>
                              <div>
                                <h4>Result</h4>
                                <pre>
                                  {selectedWorkflowExecution.result
                                    ? JSON.stringify(
                                        selectedWorkflowExecution.result,
                                        null,
                                        2,
                                      )
                                    : "No result recorded yet."}
                                </pre>
                              </div>
                            </div>
                          </div>
                        )}
                      </>
                    ) : (
                      <EmptyState
                        title="No executions yet"
                        detail="Matching events will create executions here."
                      />
                    )}
                  </section>
                </>
              )}

              <footer className="page-footer">
                <span>
                  WorkSphere <i>·</i> Project work, in good company.
                </span>
                <span>
                  Connected workspace <i>·</i> {dashboard.organization.name}
                </span>
              </footer>
            </>
          ) : view === "notifications" ? (
            <>
              <section className="panel portfolio-panel">
                <div className="panel-heading portfolio-heading">
                  <div>
                    <h2>Inbox</h2>
                    <p>
                      Assignments, mentions, and comments involving you in this
                      organization.
                    </p>
                  </div>
                  <label className="notifications-filter">
                    <input
                      checked={notificationsUnreadOnly}
                      onChange={(event) =>
                        setNotificationsUnreadOnly(event.target.checked)
                      }
                      type="checkbox"
                    />
                    Unread only
                  </label>
                </div>

                {notificationsLoading ? (
                  <div className="task-detail-message" role="status">
                    Loading notifications…
                  </div>
                ) : notificationsError ? (
                  <div className="task-detail-message" role="alert">
                    <p>{notificationsError}</p>
                    <button
                      className="button button-secondary"
                      onClick={() =>
                        setNotificationsRetry((retry) => retry + 1)
                      }
                      type="button"
                    >
                      Try again
                    </button>
                  </div>
                ) : notifications.length ? (
                  <ul className="notifications-list">
                    {notifications.map((notification) => (
                      <li
                        className={`notification-item${notification.readAt ? "" : " is-unread"}`}
                        key={notification.id}
                      >
                        {!notification.readAt && (
                          <span
                            aria-label="Unread"
                            className="notification-dot"
                          />
                        )}
                        <div className="notification-main">
                          <strong>{notification.title}</strong>
                          <p>{notification.body}</p>
                          <small>
                            {notification.actor
                              ? `${notification.actor.name} · `
                              : ""}
                            {notification.project?.name ?? "Organization"} ·{" "}
                            {relativeTime(notification.createdAt)}
                            {notification.delivery
                              ? ` · ${displayRole(notification.delivery.status)}`
                              : ""}
                          </small>
                        </div>
                        <div className="project-row-actions">
                          {notification.task && notification.project && (
                            <button
                              className="button button-secondary project-action-button"
                              onClick={() =>
                                setTaskDetailTarget({
                                  id: notification.task!.id,
                                  project: notification.project!,
                                })
                              }
                              type="button"
                            >
                              Open task
                            </button>
                          )}
                          {!notification.readAt && (
                            <button
                              className="button button-secondary project-action-button"
                              disabled={
                                notificationActionId === notification.id
                              }
                              onClick={() =>
                                void markNotificationAsRead(notification)
                              }
                              type="button"
                            >
                              {notificationActionId === notification.id
                                ? "Updating…"
                                : "Mark read"}
                            </button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState
                    title={
                      notificationsUnreadOnly
                        ? "No unread notifications"
                        : "No notifications yet"
                    }
                    detail="Assignments, mentions, and comments involving you will appear here."
                  />
                )}
              </section>

              <footer className="page-footer">
                <span>
                  WorkSphere <i>·</i> Project work, in good company.
                </span>
                <span>
                  Connected workspace <i>·</i> {dashboard.organization.name}
                </span>
              </footer>
            </>
          ) : view === "analytics" ? (
            <>
              {analyticsLoading ? (
                <section className="panel">
                  <div className="task-detail-message" role="status">
                    Computing analytics…
                  </div>
                </section>
              ) : analyticsError ? (
                <section className="panel">
                  <div className="task-detail-message" role="alert">
                    <p>{analyticsError}</p>
                    {role === "TEAM_MEMBER" ||
                    analyticsError.toLowerCase().includes("role") ? (
                      <button
                        className="button button-primary"
                        onClick={() => void onOpenTasks()}
                        type="button"
                      >
                        Go to My Work →
                      </button>
                    ) : (
                      <button
                        className="button button-secondary"
                        onClick={() => setAnalyticsRetry((retry) => retry + 1)}
                        type="button"
                      >
                        Try again
                      </button>
                    )}
                  </div>
                </section>
              ) : analyticsData ? (
                <>
                  <section
                    className="stats-grid portfolio-stats"
                    aria-label="Analytics summary"
                  >
                    <PortfolioStat
                      label="Open tasks"
                      count={analyticsData.summary.openTasks}
                      tone="violet"
                    />
                    <PortfolioStat
                      label={`Overdue (${analyticsData.summary.overdueRate}%)`}
                      count={analyticsData.summary.overdueTasks}
                      tone="amber"
                    />
                    <PortfolioStat
                      label={`Completion (${analyticsData.summary.completionRate}%)`}
                      count={analyticsData.summary.completedInRange}
                      tone="green"
                    />
                    <PortfolioStat
                      label="Avg cycle days"
                      count={analyticsData.summary.averageCycleDays ?? 0}
                      tone="blue"
                    />
                  </section>

                  <div className="analytics-visual-grid">
                    <section className="panel flow-panel" style={{ marginTop: 0 }}>
                      <div className="flow-panel-head">
                        <div>
                          <h2>Delivery &amp; Overdue Rates</h2>
                          <p>Live completion efficiency vs. overdue ratio.</p>
                        </div>
                        <span className="module-pill module-tone-analytics">
                          FastAPI Compute
                        </span>
                      </div>
                      <div className="rate-bar-row">
                        <div className="rate-bar-label">
                          <span>Completion rate</span>
                          <span>{analyticsData.summary.completionRate}%</span>
                        </div>
                        <div className="rate-bar-track">
                          <div
                            className="rate-bar-fill-teal"
                            style={{
                              width: `${Math.min(100, Math.max(0, analyticsData.summary.completionRate))}%`,
                            }}
                          />
                        </div>
                      </div>
                      <div className="rate-bar-row">
                        <div className="rate-bar-label">
                          <span>Overdue rate</span>
                          <span>{analyticsData.summary.overdueRate}%</span>
                        </div>
                        <div className="rate-bar-track">
                          <div
                            className="rate-bar-fill-coral"
                            style={{
                              width: `${Math.min(100, Math.max(0, analyticsData.summary.overdueRate))}%`,
                            }}
                          />
                        </div>
                      </div>
                    </section>

                    <section className="panel flow-panel" style={{ marginTop: 0 }}>
                      <div className="flow-panel-head">
                        <div>
                          <h2>Analytics Service Flow</h2>
                          <p>Express-authorized compute pipeline via FastAPI.</p>
                        </div>
                        <span className="module-pill module-tone-overview">
                          {analyticsData.summary.totalTasks} tasks
                        </span>
                      </div>
                      <div className="flow-diagram">
                        <div className="flow-node flow-navy">
                          <span className="flow-step-tag">01 · Auth</span>
                          <strong>Express RBAC</strong>
                          <small>Tenant-scoped task snapshot</small>
                        </div>
                        <span className="flow-arrow" aria-hidden="true">→</span>
                        <div className="flow-node flow-cyan">
                          <span className="flow-step-tag">02 · Compute</span>
                          <strong>FastAPI Engine</strong>
                          <small>Cycle time, workload &amp; health</small>
                        </div>
                        <span className="flow-arrow" aria-hidden="true">→</span>
                        <div className="flow-node flow-teal">
                          <span className="flow-step-tag">03 · Render</span>
                          <strong>Insights UI</strong>
                          <small>{analyticsData.projects.length} projects scored</small>
                        </div>
                      </div>
                    </section>
                  </div>

                  <section className="panel portfolio-panel">
                    <div className="panel-heading portfolio-heading">
                      <div>
                        <h2>Project health</h2>
                        <p>
                          Completion progress weighted with overdue open work
                          for the selected range.
                        </p>
                      </div>
                      <span className="panel-kicker">
                        {analyticsData.summary.totalTasks} parent tasks
                      </span>
                    </div>
                    {analyticsData.projects.length ? (
                      <div className="table-scroll">
                        <table className="data-table analytics-table">
                          <thead>
                            <tr>
                              <th>Project</th>
                              <th>Progress</th>
                              <th>Health</th>
                              <th>Overdue</th>
                            </tr>
                          </thead>
                          <tbody>
                            {analyticsData.projects.map((project) => (
                              <tr key={project.projectId}>
                                <td>
                                  <strong>{project.projectName}</strong>
                                  <small>
                                    {project.completedTasks} of{" "}
                                    {project.totalTasks} tasks complete
                                  </small>
                                </td>
                                <td>
                                  <div className="table-progress">
                                    <span>{project.progress}%</span>
                                    <i>
                                      <b
                                        style={{
                                          width: `${project.progress}%`,
                                        }}
                                      />
                                    </i>
                                  </div>
                                </td>
                                <td>
                                  <span
                                    className={`status-badge ${project.healthStatus === "Healthy" ? "green" : project.healthStatus === "At risk" ? "amber" : project.healthStatus === "Critical" ? "slate" : "slate"}`}
                                  >
                                    {project.healthStatus}
                                    {project.healthScore !== null &&
                                      ` · ${project.healthScore}`}
                                  </span>
                                </td>
                                <td>{project.overdueTasks}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <EmptyState
                        title="No task data yet"
                        detail="Analytics will appear after tasks are created in this organization."
                      />
                    )}
                  </section>

                  <section className="analytics-grid">
                    <div className="panel">
                      <div className="panel-heading">
                        <div>
                          <h2>Workload</h2>
                          <p>Open parent tasks weighted by priority.</p>
                        </div>
                      </div>
                      {analyticsData.workload.length ? (
                        <ul className="analytics-workload">
                          {analyticsData.workload.map((entry) => {
                            const maxLoad = Math.max(
                              ...analyticsData.workload.map(
                                (item) => item.weightedLoad,
                              ),
                              1,
                            );
                            return (
                              <li key={entry.assigneeId ?? "unassigned"}>
                                <div className="analytics-workload-row">
                                  <strong>{entry.assigneeName}</strong>
                                  <span>
                                    {entry.openTasks} open · load{" "}
                                    {entry.weightedLoad} · {entry.overdueTasks}{" "}
                                    overdue
                                  </span>
                                </div>
                                <div className="milestone-progress">
                                  <span
                                    style={{
                                      width: `${Math.round((entry.weightedLoad / maxLoad) * 100)}%`,
                                    }}
                                  />
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <EmptyState
                          title="No open workload"
                          detail="Open parent tasks will appear here."
                        />
                      )}
                    </div>

                    <div className="panel">
                      <div className="panel-heading">
                        <div>
                          <h2>Delivery trend</h2>
                          <p>
                            Completed parent tasks per day in the selected
                            range.
                          </p>
                        </div>
                        <span className="panel-kicker">
                          {analyticsData.summary.completedInRange} completed
                        </span>
                      </div>
                      {analyticsData.deliveryTrend.length ? (
                        <>
                          <div className="analytics-trend" aria-hidden="true">
                            {analyticsData.deliveryTrend.map((day) => {
                              const maxCompleted = Math.max(
                                ...analyticsData.deliveryTrend.map(
                                  (item) => item.completed,
                                ),
                                1,
                              );
                              return (
                                <span
                                  key={day.date}
                                  style={{
                                    height: `${Math.max(8, Math.round((day.completed / maxCompleted) * 100))}%`,
                                  }}
                                  title={`${day.date}: ${day.completed} completed`}
                                />
                              );
                            })}
                          </div>
                          <div className="analytics-trend-labels">
                            <span>{analyticsData.deliveryTrend[0]?.date}</span>
                            <span>
                              {analyticsData.deliveryTrend.at(-1)?.date}
                            </span>
                          </div>
                          <p className="form-note">
                            Median cycle time:{" "}
                            {analyticsData.summary.medianCycleDays ?? "—"} days
                          </p>
                        </>
                      ) : (
                        <EmptyState
                          title="No delivery data"
                          detail="Completions in the selected range will appear here."
                        />
                      )}
                    </div>
                  </section>
                </>
              ) : null}

              <footer className="page-footer">
                <span>
                  WorkSphere <i>·</i> Project work, in good company.
                </span>
                <span>
                  Connected workspace <i>·</i> {dashboard.organization.name}
                </span>
              </footer>
            </>
          ) : view === "teams" ? (
            <>
              <section
                className="stats-grid portfolio-stats"
                aria-label="Team summary"
              >
                <PortfolioStat
                  label="Teams"
                  count={teams.length}
                  tone="violet"
                />
                <PortfolioStat
                  label="Team assignments"
                  count={teams.reduce(
                    (total, team) => total + team.counts.members,
                    0,
                  )}
                  tone="blue"
                />
                <PortfolioStat
                  label="With a lead"
                  count={teams.filter((team) => team.lead).length}
                  tone="green"
                />
                <PortfolioStat
                  label="Unique members"
                  count={
                    new Set(
                      teams.flatMap((team) =>
                        team.members.map(({ userId }) => userId),
                      ),
                    ).size
                  }
                  tone="amber"
                />
              </section>

              <section className="panel portfolio-panel">
                <div className="panel-heading portfolio-heading">
                  <div>
                    <h2>Teams</h2>
                    <p>
                      Delivery teams, leads, and membership for this
                      organization.
                    </p>
                  </div>
                  <span className="panel-kicker">{teams.length} shown</span>
                </div>

                {teamNotice && (
                  <p className="task-detail-notice" role="status">
                    {teamNotice}
                  </p>
                )}
                {teamError && (
                  <p className="form-error" role="alert">
                    {teamError}
                  </p>
                )}

                {teamsLoading ? (
                  <div className="task-detail-message" role="status">
                    Loading teams…
                  </div>
                ) : teamsError ? (
                  <div className="task-detail-message" role="alert">
                    <p>{teamsError}</p>
                    <button
                      className="button button-secondary"
                      onClick={() => setTeamsRetry((retry) => retry + 1)}
                      type="button"
                    >
                      Try again
                    </button>
                  </div>
                ) : teams.length ? (
                  <div className="team-layout">
                    <div className="team-list" aria-label="Teams">
                      {teams.map((team) => (
                        <button
                          className={`team-list-item${selectedTeam?.id === team.id ? " is-selected" : ""}`}
                          key={team.id}
                          onClick={() => {
                            setSelectedTeamId(team.id);
                            setAddTeamMemberUserId("");
                          }}
                          type="button"
                        >
                          <span
                            className="team-list-initials"
                            aria-hidden="true"
                          >
                            {initials(team.name)}
                          </span>
                          <span>
                            <strong>{team.name}</strong>
                            <small>
                              {team.lead ? `Lead ${team.lead.name}` : "No lead"}{" "}
                              · {team.counts.members} members
                            </small>
                          </span>
                        </button>
                      ))}
                    </div>

                    {selectedTeam && (
                      <section
                        aria-label={`${selectedTeam.name} details`}
                        className="team-detail"
                      >
                        <div className="team-detail-heading">
                          <div>
                            <h3>{selectedTeam.name}</h3>
                            <p>
                              {selectedTeam.description ||
                                "No description provided."}
                            </p>
                          </div>
                          {teamsCanManage && (
                            <div className="project-row-actions">
                              <button
                                className="button button-secondary project-action-button"
                                onClick={() => openEditTeam(selectedTeam)}
                                type="button"
                              >
                                Edit team
                              </button>
                              <button
                                className="button button-secondary project-action-button is-danger"
                                disabled={deletingTeamId === selectedTeam.id}
                                onClick={() =>
                                  void deleteSelectedTeam(selectedTeam)
                                }
                                type="button"
                              >
                                {deletingTeamId === selectedTeam.id
                                  ? "Deleting…"
                                  : "Delete"}
                              </button>
                            </div>
                          )}
                        </div>

                        <div className="milestone-meta">
                          <span>
                            Lead{" "}
                            <strong>
                              {selectedTeam.lead?.name ?? "Unassigned"}
                            </strong>
                          </span>
                          <span>
                            Members{" "}
                            <strong>{selectedTeam.counts.members}</strong>
                          </span>
                          <span>
                            Created{" "}
                            <strong>{dateLabel(selectedTeam.createdAt)}</strong>
                          </span>
                          <span>
                            Updated{" "}
                            <strong>
                              {relativeTime(selectedTeam.updatedAt)}
                            </strong>
                          </span>
                        </div>

                        {teamsCanManage &&
                          eligibleTeamMembers.filter(
                            (member) =>
                              !selectedTeam.members.some(
                                (membership) => membership.userId === member.id,
                              ),
                          ).length > 0 && (
                            <div className="team-add-member">
                              <label htmlFor="add-team-member-user">
                                Add organization member
                              </label>
                              <div className="team-add-member-row">
                                <select
                                  id="add-team-member-user"
                                  onChange={(event) =>
                                    setAddTeamMemberUserId(event.target.value)
                                  }
                                  value={addTeamMemberUserId}
                                >
                                  <option value="">Select a member</option>
                                  {eligibleTeamMembers
                                    .filter(
                                      (member) =>
                                        !selectedTeam.members.some(
                                          (membership) =>
                                            membership.userId === member.id,
                                        ),
                                    )
                                    .map((member) => (
                                      <option key={member.id} value={member.id}>
                                        {member.name} ·{" "}
                                        {displayRole(member.role)}
                                      </option>
                                    ))}
                                </select>
                                <button
                                  className="button button-primary"
                                  disabled={
                                    !addTeamMemberUserId ||
                                    Boolean(teamActionUserId)
                                  }
                                  onClick={() => void addSelectedTeamMember()}
                                  type="button"
                                >
                                  Add member
                                </button>
                              </div>
                            </div>
                          )}

                        <ul className="project-members-list team-members-list">
                          {selectedTeam.members.map((membership) => (
                            <li
                              className="project-member-row team-member-row"
                              key={membership.userId}
                            >
                              <span
                                aria-hidden="true"
                                className="task-comment-avatar"
                              >
                                {initials(membership.user.name)}
                              </span>
                              <div className="project-member-main">
                                <strong>
                                  {membership.user.name}
                                  {selectedTeam.leadUserId ===
                                    membership.userId && (
                                    <span className="project-member-you">
                                      Lead
                                    </span>
                                  )}
                                </strong>
                                <small>
                                  {membership.user.email} · joined{" "}
                                  {relativeTime(membership.joinedAt)}
                                </small>
                              </div>
                              {teamsCanManage && (
                                <button
                                  className="button button-secondary project-action-button is-danger"
                                  disabled={
                                    teamActionUserId === membership.userId
                                  }
                                  onClick={() =>
                                    void removeSelectedTeamMember(
                                      membership.userId,
                                      membership.user.name,
                                    )
                                  }
                                  type="button"
                                >
                                  {teamActionUserId === membership.userId
                                    ? "Removing…"
                                    : "Remove"}
                                </button>
                              )}
                            </li>
                          ))}
                        </ul>
                        {selectedTeam.members.length === 0 && (
                          <p className="task-detail-empty">
                            No members have been added to this team.
                          </p>
                        )}
                      </section>
                    )}
                  </div>
                ) : (
                  <EmptyState
                    title="No teams yet"
                    detail={
                      teamsCanManage
                        ? "Create a team to group people for delivery work."
                        : "Teams in this organization will appear here."
                    }
                  />
                )}
              </section>

              <footer className="page-footer">
                <span>
                  WorkSphere <i>·</i> Project work, in good company.
                </span>
                <span>
                  Connected workspace <i>·</i> {dashboard.organization.name}
                </span>
              </footer>
            </>
          ) : view === "members" ? (
            <>
              <section
                className="stats-grid portfolio-stats"
                aria-label="Organization member summary"
              >
                <PortfolioStat
                  label="All members"
                  count={organizationMembers.length}
                  tone="violet"
                />
                <PortfolioStat
                  label="Active"
                  count={
                    organizationMembers.filter(
                      (member) => member.status === "ACTIVE",
                    ).length
                  }
                  tone="green"
                />
                <PortfolioStat
                  label="Suspended"
                  count={
                    organizationMembers.filter(
                      (member) => member.status === "SUSPENDED",
                    ).length
                  }
                  tone="amber"
                />
                <PortfolioStat
                  label="Pending invites"
                  count={
                    organizationInvitations.filter(
                      (invitation) => invitation.status === "PENDING",
                    ).length
                  }
                  tone="blue"
                />
              </section>

              <section className="panel portfolio-panel">
                <div className="panel-heading portfolio-heading">
                  <div>
                    <h2>Organization members</h2>
                    <p>
                      Roles and access status for everyone in this organization.
                    </p>
                  </div>
                  <span className="panel-kicker">
                    {organizationMembers.length} shown
                  </span>
                </div>

                {organizationNotice && (
                  <p className="task-detail-notice" role="status">
                    {organizationNotice}
                  </p>
                )}
                {organizationError && (
                  <p className="form-error" role="alert">
                    {organizationError}
                  </p>
                )}

                {showInviteForm &&
                  (role === "OWNER" || role === "PROJECT_MANAGER") && (
                    <form
                      className="task-form organization-invite-form"
                      onSubmit={submitOrganizationInvitation}
                    >
                      <div className="form-row">
                        <div>
                          <label htmlFor="organization-invite-email">
                            Email address
                          </label>
                          <input
                            id="organization-invite-email"
                            onChange={(event) =>
                              setInviteEmail(event.target.value)
                            }
                            placeholder="person@company.com"
                            required
                            type="email"
                            value={inviteEmail}
                          />
                        </div>
                        <div>
                          <label htmlFor="organization-invite-role">
                            Organization role
                          </label>
                          <select
                            id="organization-invite-role"
                            onChange={(event) =>
                              setInviteRole(event.target.value)
                            }
                            value={inviteRole}
                          >
                            <option value="TEAM_MEMBER">Team member</option>
                            <option value="PROJECT_MANAGER">
                              Project manager
                            </option>
                            <option value="AUDITOR">Auditor</option>
                            {role === "OWNER" && (
                              <option value="OWNER">Owner</option>
                            )}
                          </select>
                        </div>
                      </div>
                      <div className="modal-actions">
                        <button
                          className="button button-secondary"
                          disabled={inviteSubmitting}
                          onClick={() => setShowInviteForm(false)}
                          type="button"
                        >
                          Cancel
                        </button>
                        <button
                          className="button button-primary"
                          disabled={inviteSubmitting}
                          type="submit"
                        >
                          {inviteSubmitting ? "Creating…" : "Create invitation"}
                        </button>
                      </div>
                    </form>
                  )}

                {lastInviteLink && (
                  <div className="invite-link-box">
                    <label htmlFor="organization-invite-link">
                      Invitation link
                    </label>
                    <div className="invite-link-row">
                      <input
                        id="organization-invite-link"
                        readOnly
                        value={lastInviteLink}
                      />
                      <button
                        className="button button-secondary"
                        onClick={() => {
                          void navigator.clipboard
                            ?.writeText(lastInviteLink)
                            .then(() => setInviteLinkCopied(true))
                            .catch(() => setInviteLinkCopied(false));
                        }}
                        type="button"
                      >
                        {inviteLinkCopied ? "Copied" : "Copy link"}
                      </button>
                      <button
                        className="button button-secondary"
                        onClick={() => {
                          setLastInviteLink("");
                          setInviteLinkCopied(false);
                        }}
                        type="button"
                      >
                        Done
                      </button>
                    </div>
                    <p className="form-note">
                      Email delivery is not connected yet. Share this link
                      directly with the invitee; it expires in 7 days.
                    </p>
                  </div>
                )}

                {organizationDirectoryLoading ? (
                  <div className="task-detail-message" role="status">
                    Loading organization members…
                  </div>
                ) : organizationDirectoryError ? (
                  <div className="task-detail-message" role="alert">
                    <p>{organizationDirectoryError}</p>
                    <button
                      className="button button-secondary"
                      onClick={() => setOrganizationRetry((retry) => retry + 1)}
                      type="button"
                    >
                      Try again
                    </button>
                  </div>
                ) : organizationMembers.length ? (
                  <ul className="project-members-list">
                    {organizationMembers.map((member) => {
                      const isSelf = member.userId === user.id;
                      const canManageMember =
                        (role === "OWNER" || role === "PROJECT_MANAGER") &&
                        !isSelf;
                      return (
                        <li className="project-member-row" key={member.userId}>
                          <span
                            aria-hidden="true"
                            className="task-comment-avatar"
                          >
                            {initials(member.user.name)}
                          </span>
                          <div className="project-member-main">
                            <strong>
                              {member.user.name}
                              {isSelf && (
                                <span className="project-member-you">You</span>
                              )}
                            </strong>
                            <small>
                              {member.user.email} · {member.counts.projects}{" "}
                              projects · {member.counts.teams} teams
                            </small>
                          </div>
                          {role === "OWNER" && !isSelf ? (
                            <select
                              aria-label={`Organization role for ${member.user.name}`}
                              disabled={organizationActionId === member.userId}
                              onChange={(event) =>
                                void updateSelectedOrganizationMember(member, {
                                  role: event.target.value,
                                })
                              }
                              value={member.role}
                            >
                              <option value="OWNER">Owner</option>
                              <option value="PROJECT_MANAGER">
                                Project manager
                              </option>
                              <option value="TEAM_MEMBER">Team member</option>
                              <option value="AUDITOR">Auditor</option>
                            </select>
                          ) : (
                            <span className="status-badge slate">
                              {displayRole(member.role)}
                            </span>
                          )}
                          <span
                            className={`status-badge ${statusTone(member.status)}`}
                          >
                            {statusLabel(member.status)}
                          </span>
                          {canManageMember && (
                            <div className="project-row-actions">
                              {member.status === "ACTIVE" ? (
                                <button
                                  className="button button-secondary project-action-button"
                                  disabled={
                                    organizationActionId === member.userId
                                  }
                                  onClick={() => {
                                    if (
                                      window.confirm(
                                        `Suspend ${member.user.name}? Their sessions will be revoked.`,
                                      )
                                    )
                                      void updateSelectedOrganizationMember(
                                        member,
                                        { status: "SUSPENDED" },
                                      );
                                  }}
                                  type="button"
                                >
                                  Suspend
                                </button>
                              ) : (
                                <button
                                  className="button button-secondary project-action-button"
                                  disabled={
                                    organizationActionId === member.userId
                                  }
                                  onClick={() =>
                                    void updateSelectedOrganizationMember(
                                      member,
                                      { status: "ACTIVE" },
                                    )
                                  }
                                  type="button"
                                >
                                  Reactivate
                                </button>
                              )}
                              {member.status !== "REMOVED" && (
                                <button
                                  className="button button-secondary project-action-button is-danger"
                                  disabled={
                                    organizationActionId === member.userId
                                  }
                                  onClick={() => {
                                    if (
                                      window.confirm(
                                        `Remove ${member.user.name} from this organization?`,
                                      )
                                    )
                                      void updateSelectedOrganizationMember(
                                        member,
                                        { status: "REMOVED" },
                                      );
                                  }}
                                  type="button"
                                >
                                  Remove
                                </button>
                              )}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <EmptyState
                    title="No members found"
                    detail="Organization members will appear here."
                  />
                )}
              </section>

              {(role === "OWNER" || role === "PROJECT_MANAGER") && (
                <section className="panel portfolio-panel">
                  <div className="panel-heading portfolio-heading">
                    <div>
                      <h2>Invitations</h2>
                      <p>
                        Pending, accepted, expired, and revoked organization
                        invitations.
                      </p>
                    </div>
                    <span className="panel-kicker">
                      {organizationInvitations.length} invitations
                    </span>
                  </div>
                  {organizationInvitations.length ? (
                    <ul className="project-members-list">
                      {organizationInvitations.map((invitation) => (
                        <li
                          className="project-member-row organization-invitation-row"
                          key={invitation.id}
                        >
                          <span
                            aria-hidden="true"
                            className="task-comment-avatar"
                          >
                            {initials(invitation.email)}
                          </span>
                          <div className="project-member-main">
                            <strong>{invitation.email}</strong>
                            <small>
                              {displayRole(invitation.role)} · invited by{" "}
                              {invitation.invitedBy.name} · expires{" "}
                              {dateLabel(invitation.expiresAt)}
                            </small>
                          </div>
                          <span
                            className={`status-badge ${statusTone(invitation.status)}`}
                          >
                            {statusLabel(invitation.status) ===
                            invitation.status
                              ? displayRole(invitation.status)
                              : statusLabel(invitation.status)}
                          </span>
                          {(invitation.status === "PENDING" ||
                            invitation.status === "EXPIRED") && (
                            <div className="project-row-actions">
                              <button
                                className="button button-secondary project-action-button"
                                disabled={
                                  organizationActionId === invitation.id
                                }
                                onClick={() =>
                                  void resendSelectedOrganizationInvitation(
                                    invitation,
                                  )
                                }
                                type="button"
                              >
                                {organizationActionId === invitation.id
                                  ? "Working…"
                                  : "Resend"}
                              </button>
                              <button
                                className="button button-secondary project-action-button is-danger"
                                disabled={
                                  organizationActionId === invitation.id
                                }
                                onClick={() =>
                                  void revokeSelectedOrganizationInvitation(
                                    invitation,
                                  )
                                }
                                type="button"
                              >
                                Revoke
                              </button>
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <EmptyState
                      title="No invitations yet"
                      detail="Invitations you send will appear here."
                    />
                  )}
                </section>
              )}

              <footer className="page-footer">
                <span>
                  WorkSphere <i>·</i> Project work, in good company.
                </span>
                <span>
                  Connected workspace <i>·</i> {dashboard.organization.name}
                </span>
              </footer>
            </>
          ) : view === "milestones" ? (
            <>
              <section
                className="stats-grid portfolio-stats"
                aria-label="Milestone summary"
              >
                <PortfolioStat
                  label="Total milestones"
                  count={milestones.length}
                  tone="violet"
                />
                <PortfolioStat
                  label="Completed"
                  count={
                    milestones.filter(
                      (milestone) => milestone.status === "COMPLETED",
                    ).length
                  }
                  tone="green"
                />
                <PortfolioStat
                  label="In progress"
                  count={
                    milestones.filter(
                      (milestone) => milestone.status === "IN_PROGRESS",
                    ).length
                  }
                  tone="amber"
                />
                <PortfolioStat
                  label="Overdue"
                  count={
                    milestones.filter(
                      (milestone) =>
                        milestone.status !== "COMPLETED" &&
                        milestone.dueDate &&
                        milestone.dueDate.slice(0, 10) <
                          new Date().toISOString().slice(0, 10),
                    ).length
                  }
                  tone="blue"
                />
              </section>

              <section className="panel portfolio-panel">
                <div className="panel-heading portfolio-heading">
                  <div>
                    <h2>Milestone timeline</h2>
                    <p>
                      Delivery checkpoints for the selected project, with owners
                      and linked task progress.
                    </p>
                  </div>
                  <div className="portfolio-controls">
                    <label className="project-filter-label">
                      <span className="visually-hidden">
                        Select project for milestones
                      </span>
                      <select
                        aria-label="Select project for milestones"
                        onChange={(event) =>
                          void onSelectBoardProject(event.target.value)
                        }
                        value={boardProjectId}
                      >
                        {projects.map((project) => (
                          <option key={project.id} value={project.id}>
                            {project.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <span className="panel-kicker">
                      {milestones.length} shown
                    </span>
                  </div>
                </div>

                {milestoneNotice && (
                  <p className="task-detail-notice" role="status">
                    {milestoneNotice}
                  </p>
                )}

                {milestonesLoading ? (
                  <div className="task-detail-message" role="status">
                    Loading milestones…
                  </div>
                ) : milestonesError ? (
                  <div className="task-detail-message" role="alert">
                    <p>{milestonesError}</p>
                    <button
                      className="button button-secondary"
                      onClick={() => setMilestoneRetry((retry) => retry + 1)}
                      type="button"
                    >
                      Try again
                    </button>
                  </div>
                ) : milestones.length ? (
                  <ol className="milestone-timeline">
                    {milestones.map((milestone) => {
                      const progress = milestone.counts.tasks
                        ? Math.round(
                            (milestone.counts.completedTasks /
                              milestone.counts.tasks) *
                              100,
                          )
                        : milestone.status === "COMPLETED"
                          ? 100
                          : 0;
                      return (
                        <li className="milestone-item" key={milestone.id}>
                          <span
                            aria-hidden="true"
                            className={`kanban-status-dot ${statusTone(milestone.status)}`}
                          />
                          <div className="milestone-card">
                            <div className="milestone-card-heading">
                              <div>
                                <h3>{milestone.name}</h3>
                                <p>
                                  {milestone.description ||
                                    "No description provided."}
                                </p>
                              </div>
                              <span
                                className={`status-badge ${statusTone(milestone.status)}`}
                              >
                                {statusLabel(milestone.status)}
                              </span>
                            </div>
                            <div className="milestone-meta">
                              <span>
                                Owner{" "}
                                <strong>
                                  {milestone.owner?.name ?? "Unassigned"}
                                </strong>
                              </span>
                              <span>
                                Start{" "}
                                <strong>
                                  {dateLabel(milestone.startDate, "Not set")}
                                </strong>
                              </span>
                              <span>
                                Due{" "}
                                <strong>
                                  {dateLabel(milestone.dueDate, "Not set")}
                                </strong>
                              </span>
                              <span>
                                Tasks{" "}
                                <strong>
                                  {milestone.counts.completedTasks}/
                                  {milestone.counts.tasks} complete
                                </strong>
                              </span>
                            </div>
                            <div
                              aria-label={`${progress}% of linked tasks complete`}
                              className="milestone-progress"
                              role="progressbar"
                              aria-valuemax={100}
                              aria-valuemin={0}
                              aria-valuenow={progress}
                            >
                              <span style={{ width: `${progress}%` }} />
                            </div>
                            {milestone.canUpdate && (
                              <div className="task-comment-actions">
                                <button
                                  className="task-comment-action"
                                  onClick={() => openEditMilestone(milestone)}
                                  type="button"
                                >
                                  Edit
                                </button>
                                <button
                                  className="task-comment-action is-danger"
                                  disabled={
                                    deletingMilestoneId === milestone.id
                                  }
                                  onClick={() =>
                                    void deleteSelectedMilestone(milestone)
                                  }
                                  type="button"
                                >
                                  {deletingMilestoneId === milestone.id
                                    ? "Deleting…"
                                    : "Delete"}
                                </button>
                              </div>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <EmptyState
                    title="No milestones yet"
                    detail="Add a milestone to mark a delivery checkpoint for this project."
                  />
                )}
              </section>

              <footer className="page-footer">
                <span>
                  WorkSphere <i>·</i> Project work, in good company.
                </span>
                <span>
                  Connected workspace <i>·</i> {dashboard.organization.name}
                </span>
              </footer>
            </>
          ) : view === "projects" ? (
            <>
              <section
                className="stats-grid portfolio-stats"
                aria-label="Project portfolio summary"
              >
                <PortfolioStat
                  label="All projects"
                  count={projects.length}
                  tone="violet"
                />
                <PortfolioStat
                  label="Active"
                  count={projectCounts.active}
                  tone="green"
                />
                <PortfolioStat
                  label="Planning"
                  count={projectCounts.planning}
                  tone="blue"
                />
                <PortfolioStat
                  label="Completed"
                  count={projectCounts.completed}
                  tone="amber"
                />
              </section>

              <section className="panel flow-panel" aria-label="Portfolio stage pipeline">
                <div className="flow-panel-head">
                  <div>
                    <h2>Portfolio Delivery Pipeline</h2>
                    <p>Distribution of projects across lifecycle stages.</p>
                  </div>
                  <span className="module-pill module-tone-projects">
                    {projects.length} Total Projects
                  </span>
                </div>
                <div className="flow-diagram">
                  <div className="flow-node">
                    <span className="flow-step-tag">Stage 1</span>
                    <strong>Planning</strong>
                    <span className="flow-metric">{projectCounts.planning}</span>
                  </div>
                  <span className="flow-arrow" aria-hidden="true">→</span>
                  <div className="flow-node flow-teal">
                    <span className="flow-step-tag">Stage 2</span>
                    <strong>Active Delivery</strong>
                    <span className="flow-metric">{projectCounts.active}</span>
                  </div>
                  <span className="flow-arrow" aria-hidden="true">→</span>
                  <div className="flow-node flow-amber">
                    <span className="flow-step-tag">Stage 3</span>
                    <strong>On Hold</strong>
                    <span className="flow-metric">
                      {projects.filter((p) => p.status === "ON_HOLD").length}
                    </span>
                  </div>
                  <span className="flow-arrow" aria-hidden="true">→</span>
                  <div className="flow-node flow-violet">
                    <span className="flow-step-tag">Stage 4</span>
                    <strong>Completed</strong>
                    <span className="flow-metric">{projectCounts.completed}</span>
                  </div>
                </div>
                {projects.length > 0 && (
                  <div className="segmented-bar" aria-label="Project stage distribution">
                    <div
                      className="seg-blue"
                      style={{ width: `${(projectCounts.planning / projects.length) * 100}%` }}
                    />
                    <div
                      className="seg-teal"
                      style={{ width: `${(projectCounts.active / projects.length) * 100}%` }}
                    />
                    <div
                      className="seg-amber"
                      style={{
                        width: `${(projects.filter((p) => p.status === "ON_HOLD").length / projects.length) * 100}%`,
                      }}
                    />
                    <div
                      className="seg-violet"
                      style={{ width: `${(projectCounts.completed / projects.length) * 100}%` }}
                    />
                  </div>
                )}
              </section>

              <section className="panel portfolio-panel">
                {projectNotice && (
                  <p className="task-detail-notice" role="status">
                    {projectNotice}
                  </p>
                )}
                <div className="panel-heading portfolio-heading">
                  <div>
                    <h2>All projects</h2>
                    <p>
                      Projects you’re authorized to view in this organization.
                    </p>
                  </div>
                  <div className="portfolio-controls">
                    <label className="project-filter-label">
                      <span className="visually-hidden">
                        Filter by project status
                      </span>
                      <select
                        onChange={(event) =>
                          setProjectStatusFilter(event.target.value)
                        }
                        value={projectStatusFilter}
                      >
                        <option value="ALL">All statuses</option>
                        <option value="PLANNING">Planning</option>
                        <option value="ACTIVE">Active</option>
                        <option value="ON_HOLD">On hold</option>
                        <option value="COMPLETED">Completed</option>
                        <option value="ARCHIVED">Archived</option>
                      </select>
                    </label>
                    <span className="panel-kicker">
                      {filteredProjects.length} shown
                    </span>
                  </div>
                </div>
                {projectsLoading ? (
                  <div className="portfolio-loading" role="status">
                    Loading projects…
                  </div>
                ) : filteredProjects.length ? (
                  <div className="table-scroll">
                    <table className="data-table portfolio-table">
                      <thead>
                        <tr>
                          <th>Project</th>
                          <th>Owner</th>
                          <th>Timeline</th>
                          <th>Progress</th>
                          <th>Status</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredProjects.map((project, index) => (
                          <tr key={project.id}>
                            <td>
                              <div className="portfolio-project-cell">
                                <span
                                  className={`project-initial project-color-${index % 3}`}
                                >
                                  {initials(project.name).slice(0, 3) || "PRJ"}
                                </span>
                                <span>
                                  <strong>{project.name}</strong>
                                  <small>
                                    {project.description ||
                                      `${project.totalTasks} tasks`}
                                  </small>
                                </span>
                              </div>
                            </td>
                            <td>{project.ownerName}</td>
                            <td>
                              <span className="timeline-dates">
                                {dateLabel(project.startDate, "Not set")}
                                <span aria-hidden="true">→</span>
                                {dateLabel(project.dueDate)}
                              </span>
                            </td>
                            <td>
                              <div className="table-progress">
                                <span>{project.progress}%</span>
                                <i>
                                  <b
                                    style={{ width: `${project.progress}%` }}
                                  />
                                </i>
                              </div>
                              <small className="progress-caption">
                                {project.completedTasks} of {project.totalTasks}{" "}
                                tasks complete
                              </small>
                            </td>
                            <td>
                              <span
                                className={`status-badge ${statusTone(project.status)}`}
                              >
                                {statusLabel(project.status)}
                              </span>
                            </td>
                            <td>
                              <div className="project-row-actions">
                                {project.canManage && (
                                  <button
                                    className="button button-secondary project-action-button"
                                    onClick={() => openEditProject(project)}
                                    type="button"
                                  >
                                    Edit
                                  </button>
                                )}
                                <button
                                  className="button button-secondary project-action-button"
                                  onClick={() =>
                                    void openProjectMembers(project)
                                  }
                                  type="button"
                                >
                                  Members
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <EmptyState
                    title={
                      query || projectStatusFilter !== "ALL"
                        ? "No matching projects"
                        : "No projects yet"
                    }
                    detail={
                      query || projectStatusFilter !== "ALL"
                        ? "Try changing your search or status filter."
                        : canCreateProject
                          ? "Create a project to give your team a shared place to plan and deliver work."
                          : "Projects you can access will appear here."
                    }
                  />
                )}
              </section>
              <footer className="page-footer">
                <span>
                  WorkSphere <i>·</i> Project work, in good company.
                </span>
                <span>
                  Connected workspace <i>·</i> {dashboard.organization.name}
                </span>
              </footer>
            </>
          ) : view === "calendar" ? (
            <>
              <section
                className="panel calendar-toolbar"
                aria-label="Calendar controls"
              >
                <div className="calendar-filters">
                  <label>
                    Project
                    <select
                      aria-label="Filter calendar by project"
                      onChange={(event) =>
                        setCalendarProjectFilter(event.target.value)
                      }
                      value={calendarProjectFilter}
                    >
                      <option value="ALL">All projects</option>
                      {projects.map((project) => (
                        <option key={project.id} value={project.id}>
                          {project.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Priority
                    <select
                      aria-label="Filter calendar by priority"
                      onChange={(event) =>
                        setCalendarPriorityFilter(event.target.value)
                      }
                      value={calendarPriorityFilter}
                    >
                      <option value="ALL">All priorities</option>
                      <option value="URGENT">Urgent</option>
                      <option value="HIGH">High</option>
                      <option value="NORMAL">Normal</option>
                      <option value="LOW">Low</option>
                    </select>
                  </label>
                </div>
                <div className="calendar-navigation">
                  <button
                    className="button button-secondary"
                    onClick={() => {
                      const now = new Date();
                      setCalendarDate(
                        new Date(
                          Date.UTC(
                            now.getFullYear(),
                            now.getMonth(),
                            now.getDate(),
                          ),
                        ),
                      );
                    }}
                    type="button"
                  >
                    Today
                  </button>
                  <button
                    aria-label="Previous period"
                    className="calendar-arrow"
                    onClick={() => moveCalendar(-1)}
                    type="button"
                  >
                    ‹
                  </button>
                  <button
                    aria-label="Next period"
                    className="calendar-arrow"
                    onClick={() => moveCalendar(1)}
                    type="button"
                  >
                    ›
                  </button>
                  <h2>{calendarHeading}</h2>
                  <div
                    className="calendar-view-toggle"
                    role="group"
                    aria-label="Calendar view"
                  >
                    <button
                      aria-pressed={calendarMode === "month"}
                      className={calendarMode === "month" ? "selected" : ""}
                      onClick={() => setCalendarMode("month")}
                      type="button"
                    >
                      Month
                    </button>
                    <button
                      aria-pressed={calendarMode === "week"}
                      className={calendarMode === "week" ? "selected" : ""}
                      onClick={() => setCalendarMode("week")}
                      type="button"
                    >
                      Week
                    </button>
                  </div>
                </div>
              </section>

              {calendarLoading || projectsLoading ? (
                <section className="panel portfolio-loading" role="status">
                  Loading calendar tasks…
                </section>
              ) : (
                <>
                  <section
                    className="calendar-panel panel"
                    aria-label={`${calendarMode} task calendar`}
                  >
                    <div className="calendar-weekdays" aria-hidden="true">
                      {calendarDays.slice(0, 7).map((day) => (
                        <span key={calendarWeekdayLabel(day)}>
                          {calendarWeekdayLabel(day)}
                        </span>
                      ))}
                    </div>
                    <div
                      className={`calendar-days calendar-days-${calendarMode}`}
                    >
                      {calendarDays.map((day) => {
                        const dayKey = calendarDateKey(day);
                        const dayTasks = calendarTasksByDate[dayKey] ?? [];
                        const outsideMonth =
                          day.getUTCMonth() !== calendarDate.getUTCMonth();
                        return (
                          <section
                            aria-label={`Tasks due ${dateLabel(dayKey)}`}
                            className={`calendar-day-cell${outsideMonth && calendarMode === "month" ? " outside-month" : ""}${dayKey === localCalendarDateKey(new Date()) ? " is-today" : ""}`}
                            key={dayKey}
                            onDragOver={(event) => event.preventDefault()}
                            onDrop={(event) => {
                              event.preventDefault();
                              const task = calendarTasks.find(
                                (item) =>
                                  item.id ===
                                  event.dataTransfer.getData("text/plain"),
                              );
                              if (
                                task?.canUpdate &&
                                task.dueDate?.slice(0, 10) !== dayKey
                              )
                                void rescheduleTask(task, dayKey);
                            }}
                          >
                            <header className="calendar-day-heading">
                              <time dateTime={dayKey}>{day.getUTCDate()}</time>
                              {dayTasks.length > 0 && (
                                <span>{dayTasks.length}</span>
                              )}
                            </header>
                            <div className="calendar-day-tasks">
                              {dayTasks.map((task) => (
                                <CalendarTaskCard
                                  key={task.id}
                                  onOpenDetails={(item) =>
                                    setTaskDetailTarget(item)
                                  }
                                  onReschedule={(item, dueDate) =>
                                    void rescheduleTask(item, dueDate)
                                  }
                                  task={task}
                                />
                              ))}
                            </div>
                          </section>
                        );
                      })}
                    </div>
                  </section>
                  <section
                    className="panel calendar-unscheduled"
                    aria-label="Tasks without due dates"
                  >
                    <div className="panel-heading">
                      <div>
                        <h2>Unscheduled</h2>
                        <p>Drag a task onto a date, or set one directly.</p>
                      </div>
                      <span className="panel-kicker">
                        {undatedCalendarTasks.length} tasks
                      </span>
                    </div>
                    <div
                      className="calendar-unscheduled-list"
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={(event) => {
                        event.preventDefault();
                        const task = calendarTasks.find(
                          (item) =>
                            item.id ===
                            event.dataTransfer.getData("text/plain"),
                        );
                        if (task?.canUpdate && task.dueDate)
                          void rescheduleTask(task, null);
                      }}
                    >
                      {undatedCalendarTasks.length ? (
                        undatedCalendarTasks.map((task) => (
                          <CalendarTaskCard
                            key={task.id}
                            onOpenDetails={(item) => setTaskDetailTarget(item)}
                            onReschedule={(item, dueDate) =>
                              void rescheduleTask(item, dueDate)
                            }
                            task={task}
                          />
                        ))
                      ) : (
                        <p className="calendar-unscheduled-empty">
                          No unscheduled tasks match these filters.
                        </p>
                      )}
                    </div>
                  </section>
                </>
              )}
              <footer className="page-footer">
                <span>
                  WorkSphere <i>·</i> Project work, in good company.
                </span>
                <span>
                  Connected workspace <i>·</i> {dashboard.organization.name}
                </span>
              </footer>
            </>
          ) : view === "board" ? (
            <>
              <section
                className="panel board-toolbar"
                aria-label="Task board filters"
              >
                <div>
                  <label className="board-filter-label" htmlFor="board-project">
                    Project
                  </label>
                  <select
                    id="board-project"
                    onChange={(event) =>
                      void onSelectBoardProject(event.target.value)
                    }
                    value={boardProjectId}
                  >
                    {projects.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    className="board-filter-label"
                    htmlFor="board-priority"
                  >
                    Priority
                  </label>
                  <select
                    id="board-priority"
                    onChange={(event) =>
                      setBoardPriorityFilter(event.target.value)
                    }
                    value={boardPriorityFilter}
                  >
                    <option value="ALL">All priorities</option>
                    <option value="URGENT">Urgent</option>
                    <option value="HIGH">High</option>
                    <option value="NORMAL">Normal</option>
                    <option value="LOW">Low</option>
                  </select>
                </div>
                <span className="board-filter-note">
                  Drag a card to update its status
                </span>
              </section>

              {boardLoading ? (
                <div className="panel portfolio-loading" role="status">
                  Loading project tasks…
                </div>
              ) : !projects.length ? (
                <section className="panel">
                  <EmptyState
                    title="No projects available"
                    detail="Projects you can access will appear here."
                  />
                </section>
              ) : (
                <section className="kanban-board" aria-label="Tasks by status">
                  {taskStatuses.map((status) => {
                    const columnTasks = filteredBoardTasks.filter(
                      (task) => task.status === status,
                    );
                    return (
                      <section
                        aria-label={`${statusLabel(status)} tasks`}
                        className={`kanban-column kanban-${status.toLowerCase()}`}
                        key={status}
                        onDragOver={(event) => event.preventDefault()}
                        onDrop={(event) => {
                          event.preventDefault();
                          const draggedTask = boardTasks.find(
                            (task) =>
                              task.id ===
                              event.dataTransfer.getData("text/plain"),
                          );
                          if (
                            draggedTask?.canUpdate &&
                            draggedTask.status !== status
                          ) {
                            void changeTaskStatus(draggedTask, status);
                          }
                        }}
                      >
                        <header className="kanban-column-heading">
                          <span
                            className={`kanban-status-dot ${statusTone(status)}`}
                          />
                          <h2>{statusLabel(status)}</h2>
                          <span className="kanban-count">
                            {columnTasks.length}
                          </span>
                        </header>
                        <div className="kanban-card-list">
                          {columnTasks.length ? (
                            columnTasks.map((task) => (
                              <article
                                className={`kanban-card${task.canUpdate ? " is-draggable" : ""}`}
                                draggable={task.canUpdate}
                                key={task.id}
                                onDragStart={(event) => {
                                  event.dataTransfer.setData(
                                    "text/plain",
                                    task.id,
                                  );
                                  event.dataTransfer.effectAllowed = "move";
                                }}
                              >
                                <div className="kanban-card-topline">
                                  <span
                                    className={`priority-badge priority-${task.priority.toLowerCase()}`}
                                  >
                                    {displayRole(task.priority)}
                                  </span>
                                  <span
                                    className="kanban-card-project"
                                    title={task.project.name}
                                  >
                                    {task.project.name}
                                  </span>
                                </div>
                                <h3>
                                  <button
                                    className="task-title-link"
                                    onClick={() => setTaskDetailTarget(task)}
                                    type="button"
                                  >
                                    {task.title}
                                  </button>
                                </h3>
                                {task.description && (
                                  <p className="kanban-card-description">
                                    {task.description}
                                  </p>
                                )}
                                <div className="kanban-card-footer">
                                  <span
                                    className={`kanban-due${isOverdue(task.dueDate) && task.status !== "DONE" ? " overdue-date" : ""}`}
                                  >
                                    <span aria-hidden="true">◷</span>{" "}
                                    {task.dueDate
                                      ? dateLabel(task.dueDate)
                                      : "No due date"}
                                  </span>
                                  <div className="kanban-card-meta">
                                    {(task._count.children > 0 ||
                                      task._count.comments > 0) && (
                                      <span
                                        title={`${task._count.children} subtasks, ${task._count.comments} comments`}
                                      >
                                        ▤{" "}
                                        {task._count.children +
                                          task._count.comments}
                                      </span>
                                    )}
                                    <span
                                      className="kanban-assignee"
                                      title={
                                        task.assignee?.name ?? "Unassigned"
                                      }
                                    >
                                      {task.assignee
                                        ? initials(task.assignee.name)
                                        : "—"}
                                    </span>
                                  </div>
                                </div>
                                {task.canUpdate && (
                                  <label className="kanban-status-control">
                                    <span className="visually-hidden">
                                      Move {task.title} to
                                    </span>
                                    <select
                                      aria-label={`Move ${task.title} to another status`}
                                      onChange={(event) =>
                                        void changeTaskStatus(
                                          task,
                                          event.target.value,
                                        )
                                      }
                                      value={task.status}
                                    >
                                      {taskStatuses.map((option) => (
                                        <option key={option} value={option}>
                                          {statusLabel(option)}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                )}
                              </article>
                            ))
                          ) : (
                            <p className="kanban-empty-column">
                              {boardTasks.length &&
                              (query || boardPriorityFilter !== "ALL")
                                ? "No matching tasks"
                                : "Drop tasks here"}
                            </p>
                          )}
                        </div>
                      </section>
                    );
                  })}
                </section>
              )}
              <footer className="page-footer">
                <span>
                  WorkSphere <i>·</i> Project work, in good company.
                </span>
                <span>
                  Connected workspace <i>·</i> {dashboard.organization.name}
                </span>
              </footer>
            </>
          ) : view === "list" ? (
            <>
              <section
                className="panel task-list-toolbar"
                aria-label="Task list filters"
              >
                <div className="task-list-filters">
                  <label>
                    Project
                    <select
                      aria-label="Filter tasks by project"
                      onChange={(event) => {
                        setSelectedTaskIds([]);
                        setTaskTablePage(1);
                        void onSelectBoardProject(event.target.value);
                      }}
                      value={boardProjectId}
                    >
                      {projects.map((project) => (
                        <option key={project.id} value={project.id}>
                          {project.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Status
                    <select
                      onChange={(event) => {
                        setTaskTableStatusFilter(event.target.value);
                        setTaskTablePage(1);
                      }}
                      value={taskTableStatusFilter}
                    >
                      <option value="ALL">All statuses</option>
                      {taskStatuses.map((status) => (
                        <option key={status} value={status}>
                          {statusLabel(status)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Priority
                    <select
                      onChange={(event) => {
                        setTaskTablePriorityFilter(event.target.value);
                        setTaskTablePage(1);
                      }}
                      value={taskTablePriorityFilter}
                    >
                      <option value="ALL">All priorities</option>
                      <option value="URGENT">Urgent</option>
                      <option value="HIGH">High</option>
                      <option value="NORMAL">Normal</option>
                      <option value="LOW">Low</option>
                    </select>
                  </label>
                  <span className="panel-kicker">
                    {filteredTaskTableRows.length} tasks
                  </span>
                </div>
                {selectedRows.length > 0 && (
                  <div
                    className="bulk-task-actions"
                    aria-label="Bulk task actions"
                  >
                    <span>{selectedRows.length} selected</span>
                    <label>
                      <span className="visually-hidden">
                        Set selected task status
                      </span>
                      <select
                        onChange={(event) =>
                          setBulkTaskStatus(event.target.value)
                        }
                        value={bulkTaskStatus}
                      >
                        {taskStatuses.map((status) => (
                          <option key={status} value={status}>
                            {statusLabel(status)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      className="button button-primary"
                      disabled={bulkUpdating}
                      onClick={() => void applyBulkTaskStatus()}
                      type="button"
                    >
                      {bulkUpdating ? "Updating…" : "Apply status"}
                    </button>
                  </div>
                )}
              </section>

              {boardLoading ? (
                <div className="panel portfolio-loading" role="status">
                  Loading project tasks…
                </div>
              ) : !projects.length ? (
                <section className="panel">
                  <EmptyState
                    title="No projects available"
                    detail="Projects you can access will appear here."
                  />
                </section>
              ) : (
                <section className="panel task-list-panel">
                  {filteredTaskTableRows.length ? (
                    <>
                      <div className="table-scroll">
                        <table className="data-table task-list-table">
                          <thead>
                            <tr>
                              <th className="task-select-cell">
                                <input
                                  aria-label="Select all editable tasks on this page"
                                  checked={
                                    selectablePageRows.length > 0 &&
                                    selectablePageRows.every((task) =>
                                      selectedTaskIds.includes(task.id),
                                    )
                                  }
                                  onChange={(event) => {
                                    const visibleIds = selectablePageRows.map(
                                      (task) => task.id,
                                    );
                                    const checked = event.target.checked;
                                    setSelectedTaskIds((selected) =>
                                      checked
                                        ? Array.from(
                                            new Set([
                                              ...selected,
                                              ...visibleIds,
                                            ]),
                                          )
                                        : selected.filter(
                                            (id) => !visibleIds.includes(id),
                                          ),
                                    );
                                  }}
                                  type="checkbox"
                                />
                              </th>
                              {(
                                [
                                  ["title", "Task"],
                                  ["assignee", "Assignee"],
                                  ["dueDate", "Due date"],
                                  ["priority", "Priority"],
                                  ["status", "Status"],
                                ] as [TaskListSortField, string][]
                              ).map(([field, label]) => (
                                <th
                                  aria-sort={
                                    taskTableSort.field === field
                                      ? taskTableSort.direction === "asc"
                                        ? "ascending"
                                        : "descending"
                                      : "none"
                                  }
                                  key={field}
                                >
                                  <button
                                    className="task-sort-button"
                                    onClick={() => toggleTaskSort(field)}
                                    type="button"
                                  >
                                    {label}
                                    <span aria-hidden="true">
                                      {taskTableSort.field === field
                                        ? taskTableSort.direction === "asc"
                                          ? " ↑"
                                          : " ↓"
                                        : " ↕"}
                                    </span>
                                  </button>
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {paginatedTaskRows.map((task) => (
                              <tr key={task.id}>
                                <td className="task-select-cell">
                                  <input
                                    aria-label={`Select ${task.title}`}
                                    checked={selectedTaskIds.includes(task.id)}
                                    disabled={!task.canUpdate}
                                    onChange={(event) => {
                                      const checked = event.target.checked;
                                      setSelectedTaskIds((selected) =>
                                        checked
                                          ? [...selected, task.id]
                                          : selected.filter(
                                              (id) => id !== task.id,
                                            ),
                                      );
                                    }}
                                    type="checkbox"
                                  />
                                </td>
                                <td>
                                  <button
                                    className="task-title-link"
                                    onClick={() => setTaskDetailTarget(task)}
                                    type="button"
                                  >
                                    {task.title}
                                  </button>
                                  <small>{task.project.name}</small>
                                </td>
                                <td>{task.assignee?.name ?? "Unassigned"}</td>
                                <td>
                                  <span
                                    className={
                                      isOverdue(task.dueDate) &&
                                      task.status !== "DONE"
                                        ? "overdue-date"
                                        : ""
                                    }
                                  >
                                    {dateLabel(task.dueDate)}
                                  </span>
                                </td>
                                <td>
                                  <span
                                    className={`priority-badge priority-${task.priority.toLowerCase()}`}
                                  >
                                    {displayRole(task.priority)}
                                  </span>
                                </td>
                                <td>
                                  {task.canUpdate ? (
                                    <label className="status-select-label">
                                      <span
                                        className={`status-dot ${statusTone(task.status)}`}
                                      />
                                      <select
                                        aria-label={`Change status for ${task.title}`}
                                        onChange={(event) =>
                                          void changeTaskStatus(
                                            task,
                                            event.target.value,
                                          )
                                        }
                                        value={task.status}
                                      >
                                        {taskStatuses.map((status) => (
                                          <option key={status} value={status}>
                                            {statusLabel(status)}
                                          </option>
                                        ))}
                                      </select>
                                    </label>
                                  ) : (
                                    <span
                                      className={`status-badge ${statusTone(task.status)}`}
                                    >
                                      {statusLabel(task.status)}
                                    </span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="task-list-pagination">
                        <span>
                          Showing{" "}
                          {filteredTaskTableRows.length
                            ? (displayedTaskPage - 1) * taskTablePageSize + 1
                            : 0}
                          –
                          {Math.min(
                            displayedTaskPage * taskTablePageSize,
                            filteredTaskTableRows.length,
                          )}{" "}
                          of {filteredTaskTableRows.length}
                        </span>
                        <label>
                          Rows per page
                          <select
                            onChange={(event) => {
                              setTaskTablePageSize(Number(event.target.value));
                              setTaskTablePage(1);
                            }}
                            value={taskTablePageSize}
                          >
                            <option value={10}>10</option>
                            <option value={25}>25</option>
                            <option value={50}>50</option>
                          </select>
                        </label>
                        <button
                          aria-label="Previous page"
                          className="pagination-button"
                          disabled={displayedTaskPage <= 1}
                          onClick={() =>
                            setTaskTablePage(Math.max(1, displayedTaskPage - 1))
                          }
                          type="button"
                        >
                          ‹
                        </button>
                        <span>
                          Page {displayedTaskPage} of {taskTablePageCount}
                        </span>
                        <button
                          aria-label="Next page"
                          className="pagination-button"
                          disabled={displayedTaskPage >= taskTablePageCount}
                          onClick={() =>
                            setTaskTablePage(
                              Math.min(
                                taskTablePageCount,
                                displayedTaskPage + 1,
                              ),
                            )
                          }
                          type="button"
                        >
                          ›
                        </button>
                      </div>
                    </>
                  ) : (
                    <EmptyState
                      title={
                        boardTasks.length
                          ? "No tasks match these filters"
                          : "No tasks in this project yet"
                      }
                      detail={
                        boardTasks.length
                          ? "Adjust the status, priority, or search filters."
                          : "Create a task to start tracking project work."
                      }
                    />
                  )}
                </section>
              )}
              <footer className="page-footer">
                <span>
                  WorkSphere <i>·</i> Project work, in good company.
                </span>
                <span>
                  Connected workspace <i>·</i> {dashboard.organization.name}
                </span>
              </footer>
            </>
          ) : (
            <>
              <section
                className="stats-grid portfolio-stats"
                aria-label="My task summary"
              >
                <PortfolioStat
                  label="Assigned to me"
                  count={taskSummary.total}
                  tone="violet"
                />
                <PortfolioStat
                  label="Due today"
                  count={taskSummary.dueToday}
                  tone="blue"
                />
                <PortfolioStat
                  label="Overdue"
                  count={taskSummary.overdue}
                  tone="amber"
                />
                <PortfolioStat
                  label="Completed"
                  count={taskSummary.completed}
                  tone="green"
                />
              </section>

              <section className="panel flow-panel" aria-label="My work pipeline flowchart">
                <div className="flow-panel-head">
                  <div>
                    <h2>My Work Execution Flowchart</h2>
                    <p>Live task progression across your assigned workflow stages.</p>
                  </div>
                  <span className="module-pill module-tone-tasks">
                    {taskSummary.inProgress} In Progress
                  </span>
                </div>
                <div className="flow-diagram">
                  <div className="flow-node flow-amber">
                    <span className="flow-step-tag">Stage 01</span>
                    <strong>To Do</strong>
                    <small>Queued &amp; ready to start</small>
                    <span className="flow-metric">
                      {assignedTasks.filter((t) => t.status === "TODO").length}
                    </span>
                  </div>
                  <span className="flow-arrow" aria-hidden="true">→</span>
                  <div className="flow-node">
                    <span className="flow-step-tag">Stage 02</span>
                    <strong>In Progress</strong>
                    <small>Currently active work</small>
                    <span className="flow-metric">
                      {assignedTasks.filter((t) => t.status === "IN_PROGRESS").length}
                    </span>
                  </div>
                  <span className="flow-arrow" aria-hidden="true">→</span>
                  <div className="flow-node flow-violet">
                    <span className="flow-step-tag">Stage 03</span>
                    <strong>In Review</strong>
                    <small>Awaiting verification</small>
                    <span className="flow-metric">
                      {assignedTasks.filter((t) => t.status === "IN_REVIEW").length}
                    </span>
                  </div>
                  <span className="flow-arrow" aria-hidden="true">→</span>
                  <div className="flow-node flow-teal">
                    <span className="flow-step-tag">Stage 04</span>
                    <strong>Completed</strong>
                    <small>Delivered &amp; closed</small>
                    <span className="flow-metric">{taskSummary.completed}</span>
                  </div>
                </div>
                {taskSummary.total > 0 && (
                  <div className="segmented-bar" aria-label="Personal task stage distribution">
                    <div
                      className="seg-amber"
                      style={{
                        width: `${(assignedTasks.filter((t) => t.status === "TODO").length / taskSummary.total) * 100}%`,
                      }}
                    />
                    <div
                      className="seg-blue"
                      style={{
                        width: `${(assignedTasks.filter((t) => t.status === "IN_PROGRESS").length / taskSummary.total) * 100}%`,
                      }}
                    />
                    <div
                      className="seg-violet"
                      style={{
                        width: `${(assignedTasks.filter((t) => t.status === "IN_REVIEW").length / taskSummary.total) * 100}%`,
                      }}
                    />
                    <div
                      className="seg-teal"
                      style={{
                        width: `${(taskSummary.completed / taskSummary.total) * 100}%`,
                      }}
                    />
                  </div>
                )}
              </section>

              <section className="panel my-work-panel">
                <div className="panel-heading portfolio-heading">
                  <div>
                    <h2>Assigned to me</h2>
                    <p>
                      Tasks assigned to your account in projects you can access.
                    </p>
                  </div>
                  <span className="panel-kicker">
                    {filteredAssignedTasks.length} shown
                  </span>
                </div>
                <div
                  aria-label="Filter tasks"
                  className="task-filter-tabs"
                  role="tablist"
                >
                  {[
                    { id: "ALL", label: "All", count: taskSummary.total },
                    {
                      id: "DUE_TODAY",
                      label: "Due today",
                      count: taskSummary.dueToday,
                    },
                    {
                      id: "OVERDUE",
                      label: "Overdue",
                      count: taskSummary.overdue,
                    },
                    {
                      id: "UPCOMING",
                      label: "Upcoming",
                      count: assignedTasks.filter(
                        (task) =>
                          isUpcoming(task.dueDate) && task.status !== "DONE",
                      ).length,
                    },
                    {
                      id: "IN_PROGRESS",
                      label: "In progress",
                      count: taskSummary.inProgress,
                    },
                    {
                      id: "COMPLETED",
                      label: "Completed",
                      count: taskSummary.completed,
                    },
                  ].map((filter) => (
                    <button
                      aria-selected={taskListFilter === filter.id}
                      className={`task-filter-tab${taskListFilter === filter.id ? " selected" : ""}`}
                      key={filter.id}
                      onClick={() => setTaskListFilter(filter.id)}
                      role="tab"
                      type="button"
                    >
                      {filter.label}
                      <span>{filter.count}</span>
                    </button>
                  ))}
                </div>
                {tasksLoading ? (
                  <div className="portfolio-loading" role="status">
                    Loading your tasks…
                  </div>
                ) : filteredAssignedTasks.length ? (
                  <div className="table-scroll">
                    <table className="data-table my-work-table">
                      <thead>
                        <tr>
                          <th>Task</th>
                          <th>Project</th>
                          <th>Due date</th>
                          <th>Priority</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredAssignedTasks.map((task) => (
                          <tr key={task.id}>
                            <td>
                              <button
                                className="task-title-link"
                                onClick={() => setTaskDetailTarget(task)}
                                type="button"
                              >
                                {task.title}
                              </button>
                              <small>
                                Updated {relativeTime(task.updatedAt)}
                              </small>
                            </td>
                            <td>{task.project.name}</td>
                            <td>
                              <span
                                className={
                                  isOverdue(task.dueDate) &&
                                  task.status !== "DONE"
                                    ? "overdue-date"
                                    : isDueToday(task.dueDate)
                                      ? "due-today-label"
                                      : ""
                                }
                              >
                                {isOverdue(task.dueDate) &&
                                task.status !== "DONE"
                                  ? "Overdue · "
                                  : isDueToday(task.dueDate)
                                    ? "Today · "
                                    : ""}
                                {dateLabel(task.dueDate)}
                              </span>
                            </td>
                            <td>
                              <span
                                className={`priority-badge priority-${task.priority.toLowerCase()}`}
                              >
                                {displayRole(task.priority)}
                              </span>
                            </td>
                            <td>
                              {task.canUpdate ? (
                                <label className="status-select-label">
                                  <span
                                    className={`status-dot ${statusTone(task.status)}`}
                                  />
                                  <select
                                    aria-label={`Change status for ${task.title}`}
                                    onChange={(event) =>
                                      void changeTaskStatus(
                                        task,
                                        event.target.value,
                                      )
                                    }
                                    value={task.status}
                                  >
                                    <option value="TODO">To do</option>
                                    <option value="IN_PROGRESS">
                                      In progress
                                    </option>
                                    <option value="IN_REVIEW">In review</option>
                                    <option value="BLOCKED">Blocked</option>
                                    <option value="DONE">Completed</option>
                                  </select>
                                </label>
                              ) : (
                                <span
                                  className={`status-badge ${statusTone(task.status)}`}
                                >
                                  {statusLabel(task.status)}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <EmptyState
                    title={
                      taskSummary.total === 0
                        ? "No tasks assigned yet"
                        : "No tasks match this view"
                    }
                    detail={
                      taskSummary.total === 0
                        ? "When a teammate assigns a task to you, it will show up here."
                        : "Try another status filter or search for a different task."
                    }
                  />
                )}
              </section>
              <footer className="page-footer">
                <span>
                  WorkSphere <i>·</i> Project work, in good company.
                </span>
                <span>
                  Connected workspace <i>·</i> {dashboard.organization.name}
                </span>
              </footer>
            </>
          )}
        </div>
      </main>

      {profileDrawerOpen && (
        <div className="profile-drawer-backdrop">
          <button
            aria-label="Close profile"
            className="profile-drawer-scrim"
            onClick={() => setProfileDrawerOpen(false)}
            tabIndex={-1}
            type="button"
          />
          <aside
            aria-labelledby="profile-drawer-heading"
            aria-modal="true"
            className="profile-drawer"
            role="dialog"
          >
            <div className="profile-drawer-header">
              <div className="profile-identity">
                <span className="profile-avatar-lg">
                  {initials(user.name)}
                </span>
                <div>
                  <span className="login-eyebrow">ACCOUNT PROFILE</span>
                  <h2 id="profile-drawer-heading">{user.name}</h2>
                  <p>{user.email}</p>
                  <span className="profile-role-pill">{displayRole(role)}</span>
                </div>
              </div>
              <button
                aria-label="Close profile"
                className="modal-close"
                onClick={() => setProfileDrawerOpen(false)}
                type="button"
              >
                ×
              </button>
            </div>

            <div className="profile-tabs" role="tablist">
              <button
                aria-selected={profileTab === "details"}
                className={`profile-tab${profileTab === "details" ? " is-active" : ""}`}
                onClick={() => {
                  setProfileTab("details");
                  setProfileError("");
                }}
                role="tab"
                type="button"
              >
                Profile details
              </button>
              <button
                aria-selected={profileTab === "edit"}
                className={`profile-tab${profileTab === "edit" ? " is-active" : ""}`}
                onClick={() => {
                  setProfileNameInput(user.name);
                  setProfileError("");
                  setProfileSuccess("");
                  setProfileTab("edit");
                }}
                role="tab"
                type="button"
              >
                Edit profile
              </button>
            </div>

            <div className="profile-drawer-body">
              {profileSuccess && (
                <div className="profile-banner-success" role="status">
                  {profileSuccess}
                </div>
              )}
              {profileError && (
                <div className="profile-banner-error" role="alert">
                  {profileError}
                </div>
              )}

              {profileTab === "details" ? (
                <div className="profile-detail-grid">
                  <div className="profile-detail-item">
                    <span>Full name</span>
                    <strong>{user.name}</strong>
                  </div>
                  <div className="profile-detail-item">
                    <span>Work email</span>
                    <strong>{user.email}</strong>
                  </div>
                  <div className="profile-detail-item">
                    <span>Workspace</span>
                    <strong>{dashboard.organization.name}</strong>
                  </div>
                  <div className="profile-detail-item">
                    <span>Workspace role</span>
                    <strong>{displayRole(role)}</strong>
                  </div>
                  <div className="profile-detail-item">
                    <span>Account ID</span>
                    <strong className="profile-mono">{user.id}</strong>
                  </div>
                  <div className="profile-detail-item">
                    <span>Session status</span>
                    <strong>Active · Verified</strong>
                  </div>
                </div>
              ) : (
                <form
                  className="task-form"
                  onSubmit={async (event) => {
                    event.preventDefault();
                    const trimmed = profileNameInput.trim();
                    if (trimmed.length < 2) {
                      setProfileError(
                        "Display name must be at least 2 characters.",
                      );
                      return;
                    }
                    setProfileSaving(true);
                    setProfileError("");
                    setProfileSuccess("");
                    try {
                      await onUpdateProfile(trimmed);
                      setProfileSuccess("Profile updated successfully.");
                      setProfileTab("details");
                    } catch (cause) {
                      setProfileError(
                        cause instanceof Error
                          ? cause.message
                          : "Could not update profile.",
                      );
                    } finally {
                      setProfileSaving(false);
                    }
                  }}
                >
                  <label htmlFor="profile-name-input">Full name</label>
                  <input
                    id="profile-name-input"
                    maxLength={120}
                    minLength={2}
                    onChange={(event) => setProfileNameInput(event.target.value)}
                    required
                    value={profileNameInput}
                  />
                  <label htmlFor="profile-email-readonly">Work email</label>
                  <input
                    disabled
                    id="profile-email-readonly"
                    value={user.email}
                  />
                  <label htmlFor="profile-role-readonly">Role</label>
                  <input
                    disabled
                    id="profile-role-readonly"
                    value={displayRole(role)}
                  />
                  <div className="profile-edit-actions">
                    <button
                      className="button button-secondary"
                      onClick={() => {
                        setProfileTab("details");
                        setProfileError("");
                      }}
                      type="button"
                    >
                      Cancel
                    </button>
                    <button
                      className="button button-primary"
                      disabled={profileSaving}
                      type="submit"
                    >
                      {profileSaving ? "Saving..." : "Save changes"}
                    </button>
                  </div>
                </form>
              )}
            </div>

            <div className="profile-drawer-footer">
              <button
                className="button button-secondary"
                onClick={() => {
                  setProfileNameInput(user.name);
                  setProfileError("");
                  setProfileSuccess("");
                  setProfileTab("edit");
                }}
                type="button"
              >
                Edit profile
              </button>
              <button
                className="button button-danger-outline"
                onClick={() => {
                  setProfileDrawerOpen(false);
                  onLogout();
                }}
                type="button"
              >
                Logout
              </button>
            </div>
          </aside>
        </div>
      )}

      {showTaskForm && (
        <div className="modal-backdrop">
          <section
            aria-labelledby="create-task-heading"
            aria-modal="true"
            className="task-modal create-task-modal"
            role="dialog"
          >
            <div className="modal-heading">
              <div>
                <span className="login-eyebrow">WORKSPACE TASK</span>
                <h2 id="create-task-heading">Create a task</h2>
                <p>Set scope, ownership, priority, status, and dates.</p>
              </div>
              <button
                aria-label="Close dialog"
                className="modal-close"
                onClick={() => setShowTaskForm(false)}
                type="button"
              >
                ×
              </button>
            </div>
            {projects.length > 0 || dashboard.projectProgress.length > 0 ? (
              <form className="task-form" onSubmit={submitTask}>
                <label htmlFor="task-project">Project</label>
                <select
                  id="task-project"
                  onChange={(event) => setTaskProjectId(event.target.value)}
                  required
                  value={taskProjectId}
                >
                  {(projects.length ? projects : dashboard.projectProgress).map(
                    (project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ),
                  )}
                </select>
                <label htmlFor="task-title">Task name</label>
                <input
                  id="task-title"
                  maxLength={200}
                  onChange={(event) => setTaskTitle(event.target.value)}
                  placeholder="What needs to get done?"
                  required
                  value={taskTitle}
                />
                <label htmlFor="task-description">
                  Description <span className="optional-label">Optional</span>
                </label>
                <textarea
                  id="task-description"
                  maxLength={5000}
                  onChange={(event) => setTaskDescription(event.target.value)}
                  placeholder="Add context, acceptance criteria, or notes…"
                  rows={3}
                  value={taskDescription}
                />
                <div className="form-row">
                  <div>
                    <label htmlFor="task-priority">Priority</label>
                    <select
                      id="task-priority"
                      onChange={(event) => setTaskPriority(event.target.value)}
                      value={taskPriority}
                    >
                      <option value="LOW">Low</option>
                      <option value="NORMAL">Normal</option>
                      <option value="HIGH">High</option>
                      <option value="URGENT">Urgent</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="task-status">Status</label>
                    <select
                      id="task-status"
                      onChange={(event) => setTaskStatus(event.target.value)}
                      value={taskStatus}
                    >
                      <option value="TODO">To do</option>
                      <option value="IN_PROGRESS">In progress</option>
                      <option value="IN_REVIEW">In review</option>
                      <option value="BLOCKED">Blocked</option>
                      <option value="DONE">Done</option>
                    </select>
                  </div>
                </div>
                <label htmlFor="task-assignee">
                  Assignee <span className="optional-label">Optional</span>
                </label>
                <select
                  disabled={taskMembersLoading || Boolean(taskMembersError)}
                  id="task-assignee"
                  onChange={(event) => setTaskAssigneeId(event.target.value)}
                  value={taskAssigneeId}
                >
                  <option value="">
                    {taskMembersLoading
                      ? "Loading project members…"
                      : taskMembersError
                        ? "Could not load project members"
                        : "Unassigned"}
                  </option>
                  {taskMembers.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.name} · {member.email}
                    </option>
                  ))}
                </select>
                {taskMembersError && (
                  <p className="form-error" role="alert">
                    {taskMembersError}
                  </p>
                )}
                <div className="form-row">
                  <div>
                    <label htmlFor="task-start">Start date</label>
                    <input
                      id="task-start"
                      max={taskDueDate || undefined}
                      onChange={(event) => setTaskStartDate(event.target.value)}
                      type="date"
                      value={taskStartDate}
                    />
                  </div>
                  <div>
                    <label htmlFor="task-due">Due date</label>
                    <input
                      id="task-due"
                      min={taskStartDate || undefined}
                      onChange={(event) => setTaskDueDate(event.target.value)}
                      type="date"
                      value={taskDueDate}
                    />
                  </div>
                </div>
                <div className="task-access-note">
                  <span aria-hidden="true">◇</span>
                  <p>
                    Visibility follows project membership. Task changes are
                    recorded in workspace activity.
                  </p>
                </div>
                {taskError && (
                  <p className="form-error" role="alert">
                    {taskError}
                  </p>
                )}
                <div className="modal-actions">
                  <button
                    className="button button-secondary"
                    onClick={() => setShowTaskForm(false)}
                    type="button"
                  >
                    Cancel
                  </button>
                  <button
                    className="button button-primary"
                    disabled={taskSubmitting || !taskProjectId}
                    type="submit"
                  >
                    {taskSubmitting ? "Saving…" : "Create task"}
                  </button>
                </div>
              </form>
            ) : (
              <div className="empty-projects">
                <p>
                  You don&apos;t have a project available for task creation.
                </p>
                <button
                  className="button button-secondary"
                  onClick={() => setShowTaskForm(false)}
                  type="button"
                >
                  Close
                </button>
              </div>
            )}
          </section>
        </div>
      )}

      {showProjectForm && (
        <div className="modal-backdrop">
          <section
            aria-labelledby="create-project-heading"
            aria-modal="true"
            className="task-modal project-modal"
            role="dialog"
          >
            <div className="modal-heading">
              <div>
                <span className="login-eyebrow">PROJECT PORTFOLIO</span>
                <h2 id="create-project-heading">
                  {editingProject ? "Edit project" : "Create a project"}
                </h2>
                <p>
                  {editingProject
                    ? "Update project details, status, and timeline."
                    : "Set up a project for your organization workspace."}
                </p>
              </div>
              <button
                aria-label="Close dialog"
                className="modal-close"
                onClick={() => {
                  setShowProjectForm(false);
                  resetProjectForm();
                }}
                type="button"
              >
                ×
              </button>
            </div>
            <form className="task-form" onSubmit={submitProject}>
              <label htmlFor="project-name">Project name</label>
              <input
                id="project-name"
                maxLength={120}
                onChange={(event) => setProjectName(event.target.value)}
                placeholder="e.g. Website redesign"
                required
                value={projectName}
              />
              <label htmlFor="project-description">
                Description <span className="optional-label">Optional</span>
              </label>
              <textarea
                id="project-description"
                maxLength={2000}
                onChange={(event) => setProjectDescription(event.target.value)}
                placeholder="What is this project aiming to deliver?"
                rows={3}
                value={projectDescription}
              />
              {editingProject && (
                <>
                  <label htmlFor="project-status">Status</label>
                  <select
                    id="project-status"
                    onChange={(event) => setProjectStatus(event.target.value)}
                    value={projectStatus}
                  >
                    <option value="PLANNING">Planning</option>
                    <option value="ACTIVE">Active</option>
                    <option value="ON_HOLD">On hold</option>
                    <option value="COMPLETED">Completed</option>
                    <option value="ARCHIVED">Archived</option>
                  </select>
                </>
              )}
              <div className="form-row">
                <div>
                  <label htmlFor="project-start">
                    Start date <span className="optional-label">Optional</span>
                  </label>
                  <input
                    id="project-start"
                    max={projectDueDate || undefined}
                    onChange={(event) =>
                      setProjectStartDate(event.target.value)
                    }
                    type="date"
                    value={projectStartDate}
                  />
                </div>
                <div>
                  <label htmlFor="project-due">
                    Due date <span className="optional-label">Optional</span>
                  </label>
                  <input
                    id="project-due"
                    min={projectStartDate || undefined}
                    onChange={(event) => setProjectDueDate(event.target.value)}
                    type="date"
                    value={projectDueDate}
                  />
                </div>
              </div>
              {projectError && (
                <p className="form-error" role="alert">
                  {projectError}
                </p>
              )}
              <p className="form-note">
                {editingProject
                  ? "Project visibility follows organization and project membership permissions."
                  : "You’ll be added as the project manager. Project visibility follows organization and project membership permissions."}
              </p>
              <div className="modal-actions">
                <button
                  className="button button-secondary"
                  onClick={() => {
                    setShowProjectForm(false);
                    resetProjectForm();
                  }}
                  type="button"
                >
                  Cancel
                </button>
                <button
                  className="button button-primary"
                  disabled={projectSubmitting}
                  type="submit"
                >
                  {projectSubmitting
                    ? editingProject
                      ? "Saving…"
                      : "Creating…"
                    : editingProject
                      ? "Save project"
                      : "Create project"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {membersProject && (
        <div className="modal-backdrop">
          <section
            aria-labelledby="project-members-heading"
            aria-modal="true"
            className="task-modal project-members-modal"
            role="dialog"
          >
            <div className="modal-heading">
              <div>
                <span className="login-eyebrow">PROJECT MEMBERS</span>
                <h2 id="project-members-heading">{membersProject.name}</h2>
                <p>
                  {projectMembershipsCanManage
                    ? "Add members and adjust project access roles."
                    : "You can view project access, but you cannot change members."}
                </p>
              </div>
              <button
                aria-label="Close project members"
                className="modal-close"
                onClick={() => setMembersProject(null)}
                type="button"
              >
                ×
              </button>
            </div>

            {memberNotice && (
              <p className="task-detail-notice" role="status">
                {memberNotice}
              </p>
            )}
            {memberError && (
              <p className="form-error" role="alert">
                {memberError}
              </p>
            )}

            {projectMembershipsLoading ? (
              <div className="task-detail-message" role="status">
                Loading project members…
              </div>
            ) : projectMembershipsError ? (
              <div className="task-detail-message" role="alert">
                <p>{projectMembershipsError}</p>
                <button
                  className="button button-secondary"
                  onClick={() => void loadProjectMembershipsFor(membersProject)}
                  type="button"
                >
                  Try again
                </button>
              </div>
            ) : (
              <>
                {projectMembershipsCanManage && (
                  <div className="task-form project-member-add-form">
                    <div className="form-row">
                      <div>
                        <label htmlFor="add-project-member-user">
                          Organization member
                        </label>
                        <select
                          id="add-project-member-user"
                          onChange={(event) =>
                            setAddMemberUserId(event.target.value)
                          }
                          value={addMemberUserId}
                        >
                          <option value="">
                            {eligibleProjectMembers.length
                              ? "Select a member"
                              : "No other active members"}
                          </option>
                          {eligibleProjectMembers.map((member) => (
                            <option key={member.id} value={member.id}>
                              {member.name} · {displayRole(member.role)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label htmlFor="add-project-member-role">
                          Project role
                        </label>
                        <select
                          id="add-project-member-role"
                          onChange={(event) =>
                            setAddMemberRole(event.target.value)
                          }
                          value={addMemberRole}
                        >
                          <option value="MANAGER">Manager</option>
                          <option value="CONTRIBUTOR">Contributor</option>
                          <option value="VIEWER">Viewer</option>
                        </select>
                      </div>
                    </div>
                    <div className="modal-actions">
                      <button
                        className="button button-primary"
                        disabled={
                          !addMemberUserId || Boolean(memberActionUserId)
                        }
                        onClick={() => void addSelectedProjectMember()}
                        type="button"
                      >
                        {memberActionUserId ? "Adding…" : "Add member"}
                      </button>
                    </div>
                  </div>
                )}

                <ul className="project-members-list">
                  {projectMemberships.map((membership) => {
                    const isSelf = membership.userId === user.id;
                    return (
                      <li
                        className="project-member-row"
                        key={membership.userId}
                      >
                        <span
                          aria-hidden="true"
                          className="task-comment-avatar"
                        >
                          {initials(membership.user.name)}
                        </span>
                        <div className="project-member-main">
                          <strong>
                            {membership.user.name}
                            {isSelf && (
                              <span className="project-member-you">You</span>
                            )}
                          </strong>
                          <small>
                            {membership.user.email} ·{" "}
                            {displayRole(membership.organizationRole)} ·{" "}
                            {displayRole(membership.status)}
                          </small>
                        </div>
                        {projectMembershipsCanManage && !isSelf ? (
                          <>
                            <label
                              className="visually-hidden"
                              htmlFor={`member-role-${membership.userId}`}
                            >
                              Project role for {membership.user.name}
                            </label>
                            <select
                              disabled={
                                memberActionUserId === membership.userId
                              }
                              id={`member-role-${membership.userId}`}
                              onChange={(event) =>
                                void changeProjectMemberRole(
                                  membership,
                                  event.target.value,
                                )
                              }
                              value={membership.accessRole}
                            >
                              <option value="MANAGER">Manager</option>
                              <option value="CONTRIBUTOR">Contributor</option>
                              <option value="VIEWER">Viewer</option>
                            </select>
                            <button
                              className="button button-secondary project-action-button is-danger"
                              disabled={
                                memberActionUserId === membership.userId
                              }
                              onClick={() =>
                                void removeSelectedProjectMember(membership)
                              }
                              type="button"
                            >
                              Remove
                            </button>
                          </>
                        ) : (
                          <span className="status-badge slate">
                            {displayRole(membership.accessRole)}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </section>
        </div>
      )}

      {showWorkflowForm && (
        <div className="modal-backdrop">
          <section
            aria-labelledby="workflow-form-heading"
            aria-modal="true"
            className="task-modal create-task-modal"
            role="dialog"
          >
            <div className="modal-heading">
              <div>
                <span className="login-eyebrow">AUTOMATIONS</span>
                <h2 id="workflow-form-heading">
                  {editingWorkflow
                    ? "Edit workflow rule"
                    : "Create workflow rule"}
                </h2>
                <p>
                  When an event matches the conditions, run the actions once.
                </p>
              </div>
              <button
                aria-label="Close workflow form"
                className="modal-close"
                onClick={() => {
                  setShowWorkflowForm(false);
                  resetWorkflowForm();
                }}
                type="button"
              >
                ×
              </button>
            </div>
            <form className="task-form" onSubmit={submitWorkflow}>
              <label htmlFor="workflow-name">Rule name</label>
              <input
                id="workflow-name"
                maxLength={160}
                onChange={(event) => setWorkflowName(event.target.value)}
                placeholder="e.g. Urgent tasks go to triage"
                required
                value={workflowName}
              />

              <div className="form-row">
                <div>
                  <label htmlFor="workflow-event">Event</label>
                  <select
                    id="workflow-event"
                    onChange={(event) => setWorkflowEvent(event.target.value)}
                    value={workflowEvent}
                  >
                    <option value="TASK_CREATED">Task created</option>
                    <option value="TASK_STATUS_CHANGED">
                      Task status changed
                    </option>
                    <option value="MILESTONE_COMPLETED">
                      Milestone completed
                    </option>
                    <option value="PROJECT_STATUS_CHANGED">
                      Project status changed
                    </option>
                  </select>
                </div>
                <div>
                  <label htmlFor="workflow-enabled">State</label>
                  <select
                    id="workflow-enabled"
                    onChange={(event) =>
                      setWorkflowEnabled(event.target.value === "enabled")
                    }
                    value={workflowEnabled ? "enabled" : "disabled"}
                  >
                    <option value="enabled">Enabled</option>
                    <option value="disabled">Disabled</option>
                  </select>
                </div>
              </div>

              <span className="team-member-picker-label">
                Conditions{" "}
                <span className="optional-label">all must match</span>
              </span>
              <div className="form-row">
                <div>
                  <label htmlFor="workflow-condition-project">Project</label>
                  <select
                    id="workflow-condition-project"
                    onChange={(event) =>
                      setWorkflowConditionProjectId(event.target.value)
                    }
                    value={workflowConditionProjectId}
                  >
                    <option value="">Any project</option>
                    {projects.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="workflow-condition-priority">Priority</label>
                  <select
                    id="workflow-condition-priority"
                    onChange={(event) =>
                      setWorkflowConditionPriority(event.target.value)
                    }
                    value={workflowConditionPriority}
                  >
                    <option value="">Any priority</option>
                    <option value="LOW">Low</option>
                    <option value="NORMAL">Normal</option>
                    <option value="HIGH">High</option>
                    <option value="URGENT">Urgent</option>
                  </select>
                </div>
              </div>
              <div className="form-row">
                <div>
                  <label htmlFor="workflow-condition-assignee">Assignee</label>
                  <select
                    id="workflow-condition-assignee"
                    onChange={(event) =>
                      setWorkflowConditionAssigneeId(event.target.value)
                    }
                    value={workflowConditionAssigneeId}
                  >
                    <option value="">Any assignee</option>
                    {workflowMembers.map((member) => (
                      <option key={member.userId} value={member.userId}>
                        {member.user.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="workflow-condition-from">From status</label>
                  <select
                    id="workflow-condition-from"
                    onChange={(event) =>
                      setWorkflowConditionFromStatus(event.target.value)
                    }
                    value={workflowConditionFromStatus}
                  >
                    <option value="">Any status</option>
                    {taskStatuses.map((status) => (
                      <option key={status} value={status}>
                        {statusLabel(status)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <label htmlFor="workflow-condition-to">To status</label>
              <select
                id="workflow-condition-to"
                onChange={(event) =>
                  setWorkflowConditionToStatus(event.target.value)
                }
                value={workflowConditionToStatus}
              >
                <option value="">Any status</option>
                {taskStatuses.map((status) => (
                  <option key={status} value={status}>
                    {statusLabel(status)}
                  </option>
                ))}
              </select>
              {workflowMembersLoading && (
                <p className="form-note">Loading organization members…</p>
              )}

              <span className="team-member-picker-label">Actions</span>
              {workflowActions.map((action, index) => (
                <div className="workflow-action-row" key={index}>
                  <div>
                    <label htmlFor={`workflow-action-type-${index}`}>
                      Action {index + 1}
                    </label>
                    <select
                      id={`workflow-action-type-${index}`}
                      onChange={(event) =>
                        updateWorkflowAction(index, {
                          type: event.target
                            .value as WorkflowActionInput["type"],
                        })
                      }
                      value={action.type}
                    >
                      <option value="NOTIFY_USER">Notify user</option>
                      <option value="ASSIGN_TASK">Assign task</option>
                      <option value="SET_TASK_PRIORITY">Set priority</option>
                      <option value="SET_TASK_STATUS">Set status</option>
                    </select>
                  </div>
                  {(action.type === "NOTIFY_USER" ||
                    action.type === "ASSIGN_TASK") && (
                    <div>
                      <label htmlFor={`workflow-action-user-${index}`}>
                        User
                      </label>
                      <select
                        id={`workflow-action-user-${index}`}
                        onChange={(event) =>
                          updateWorkflowAction(index, {
                            userId: event.target.value,
                          })
                        }
                        required
                        value={action.userId}
                      >
                        <option value="">Select a member</option>
                        {workflowMembers.map((member) => (
                          <option key={member.userId} value={member.userId}>
                            {member.user.name} · {member.user.email}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {action.type === "SET_TASK_PRIORITY" && (
                    <div>
                      <label htmlFor={`workflow-action-priority-${index}`}>
                        Priority
                      </label>
                      <select
                        id={`workflow-action-priority-${index}`}
                        onChange={(event) =>
                          updateWorkflowAction(index, {
                            priority: event.target.value,
                          } as Partial<WorkflowActionInput>)
                        }
                        value={action.priority}
                      >
                        <option value="LOW">Low</option>
                        <option value="NORMAL">Normal</option>
                        <option value="HIGH">High</option>
                        <option value="URGENT">Urgent</option>
                      </select>
                    </div>
                  )}
                  {action.type === "SET_TASK_STATUS" && (
                    <div>
                      <label htmlFor={`workflow-action-status-${index}`}>
                        Status
                      </label>
                      <select
                        id={`workflow-action-status-${index}`}
                        onChange={(event) =>
                          updateWorkflowAction(index, {
                            status: event.target.value,
                          } as Partial<WorkflowActionInput>)
                        }
                        value={action.status}
                      >
                        {taskStatuses.map((status) => (
                          <option key={status} value={status}>
                            {statusLabel(status)}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {action.type === "NOTIFY_USER" && (
                    <>
                      <div>
                        <label htmlFor={`workflow-action-title-${index}`}>
                          Title <span className="optional-label">optional</span>
                        </label>
                        <input
                          id={`workflow-action-title-${index}`}
                          maxLength={200}
                          onChange={(event) =>
                            updateWorkflowAction(index, {
                              title: event.target.value,
                            } as Partial<WorkflowActionInput>)
                          }
                          value={action.title ?? ""}
                        />
                      </div>
                      <div>
                        <label htmlFor={`workflow-action-body-${index}`}>
                          Body <span className="optional-label">optional</span>
                        </label>
                        <input
                          id={`workflow-action-body-${index}`}
                          maxLength={2000}
                          onChange={(event) =>
                            updateWorkflowAction(index, {
                              body: event.target.value,
                            } as Partial<WorkflowActionInput>)
                          }
                          value={action.body ?? ""}
                        />
                      </div>
                    </>
                  )}
                  <button
                    aria-label={`Remove action ${index + 1}`}
                    className="button button-secondary workflow-action-remove"
                    disabled={workflowActions.length === 1}
                    onClick={() =>
                      setWorkflowActions((actions) =>
                        actions.filter(
                          (_, actionIndex) => actionIndex !== index,
                        ),
                      )
                    }
                    type="button"
                  >
                    Remove
                  </button>
                </div>
              ))}
              <button
                className="button button-secondary workflow-add-action"
                disabled={workflowActions.length >= 10}
                onClick={() =>
                  setWorkflowActions((actions) => [
                    ...actions,
                    { type: "NOTIFY_USER", userId: "" },
                  ])
                }
                type="button"
              >
                Add action
              </button>
              <p className="form-note">
                Workflow-applied changes do not trigger additional workflow
                rules.
              </p>

              {workflowError && (
                <p className="form-error" role="alert">
                  {workflowError}
                </p>
              )}
              <div className="modal-actions">
                <button
                  className="button button-secondary"
                  disabled={workflowSubmitting}
                  onClick={() => {
                    setShowWorkflowForm(false);
                    resetWorkflowForm();
                  }}
                  type="button"
                >
                  Cancel
                </button>
                <button
                  className="button button-primary"
                  disabled={workflowSubmitting || workflowMembersLoading}
                  type="submit"
                >
                  {workflowSubmitting
                    ? "Saving…"
                    : editingWorkflow
                      ? "Save rule"
                      : "Create rule"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {showTeamForm && (
        <div className="modal-backdrop">
          <section
            aria-labelledby="team-form-heading"
            aria-modal="true"
            className="task-modal create-task-modal"
            role="dialog"
          >
            <div className="modal-heading">
              <div>
                <span className="login-eyebrow">TEAMS</span>
                <h2 id="team-form-heading">
                  {editingTeam ? "Edit team" : "Create team"}
                </h2>
                <p>Group organization members for collaborative work.</p>
              </div>
              <button
                aria-label="Close team form"
                className="modal-close"
                onClick={() => {
                  setShowTeamForm(false);
                  resetTeamForm();
                }}
                type="button"
              >
                ×
              </button>
            </div>
            <form className="task-form" onSubmit={submitTeam}>
              <label htmlFor="team-name">Team name</label>
              <input
                id="team-name"
                maxLength={120}
                onChange={(event) => setTeamName(event.target.value)}
                placeholder="e.g. Delivery"
                required
                value={teamName}
              />

              <label htmlFor="team-description">
                Description <span className="optional-label">optional</span>
              </label>
              <textarea
                id="team-description"
                maxLength={2000}
                onChange={(event) => setTeamDescription(event.target.value)}
                rows={3}
                value={teamDescription}
              />

              <label htmlFor="team-lead">
                Team lead <span className="optional-label">optional</span>
              </label>
              <select
                id="team-lead"
                onChange={(event) => setTeamLeadUserId(event.target.value)}
                value={teamLeadUserId}
              >
                <option value="">No lead</option>
                {teamLeadOptions.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name} · {member.email}
                  </option>
                ))}
              </select>

              {!editingTeam && (
                <>
                  <span className="team-member-picker-label">
                    Initial members{" "}
                    <span className="optional-label">optional</span>
                  </span>
                  {eligibleTeamMembers.length ? (
                    <div className="team-member-picker">
                      {eligibleTeamMembers.map((member) => (
                        <label
                          className="team-member-option"
                          htmlFor={`team-member-${member.id}`}
                          key={member.id}
                        >
                          <input
                            aria-label={`Select ${member.name} as a team member`}
                            checked={teamMemberUserIds.includes(member.id)}
                            id={`team-member-${member.id}`}
                            onChange={(event) =>
                              setTeamMemberUserIds((selected) =>
                                event.target.checked
                                  ? [...selected, member.id]
                                  : selected.filter((id) => id !== member.id),
                              )
                            }
                            type="checkbox"
                          />
                          <span>
                            <strong>{member.name}</strong>
                            <small>
                              {member.email} · {displayRole(member.role)}
                            </small>
                          </span>
                        </label>
                      ))}
                    </div>
                  ) : (
                    <p className="form-note">
                      No eligible organization members are available.
                    </p>
                  )}
                  <p className="form-note">
                    The selected lead is added to the team automatically.
                  </p>
                </>
              )}

              {teamError && (
                <p className="form-error" role="alert">
                  {teamError}
                </p>
              )}
              <div className="modal-actions">
                <button
                  className="button button-secondary"
                  disabled={teamSubmitting}
                  onClick={() => {
                    setShowTeamForm(false);
                    resetTeamForm();
                  }}
                  type="button"
                >
                  Cancel
                </button>
                <button
                  className="button button-primary"
                  disabled={teamSubmitting}
                  type="submit"
                >
                  {teamSubmitting
                    ? "Saving…"
                    : editingTeam
                      ? "Save team"
                      : "Create team"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {showMilestoneForm && (
        <div className="modal-backdrop">
          <section
            aria-labelledby="milestone-form-heading"
            aria-modal="true"
            className="task-modal create-task-modal"
            role="dialog"
          >
            <div className="modal-heading">
              <div>
                <span className="login-eyebrow">MILESTONE TIMELINE</span>
                <h2 id="milestone-form-heading">
                  {editingMilestone ? "Edit milestone" : "Create milestone"}
                </h2>
                <p>
                  Set a delivery checkpoint for{" "}
                  {projects.find((project) => project.id === boardProjectId)
                    ?.name ?? "the selected project"}
                  .
                </p>
              </div>
              <button
                aria-label="Close milestone form"
                className="modal-close"
                onClick={() => {
                  setShowMilestoneForm(false);
                  resetMilestoneForm();
                }}
                type="button"
              >
                ×
              </button>
            </div>
            <form className="task-form" onSubmit={submitMilestone}>
              <label htmlFor="milestone-name">Name</label>
              <input
                id="milestone-name"
                maxLength={160}
                onChange={(event) => setMilestoneName(event.target.value)}
                placeholder="e.g. Beta launch"
                required
                value={milestoneName}
              />

              <label htmlFor="milestone-description">Description</label>
              <textarea
                id="milestone-description"
                maxLength={2000}
                onChange={(event) =>
                  setMilestoneDescription(event.target.value)
                }
                rows={3}
                value={milestoneDescription}
              />

              <div className="form-row">
                <div>
                  <label htmlFor="milestone-status">Status</label>
                  <select
                    id="milestone-status"
                    onChange={(event) => setMilestoneStatus(event.target.value)}
                    value={milestoneStatus}
                  >
                    <option value="NOT_STARTED">Not started</option>
                    <option value="IN_PROGRESS">In progress</option>
                    <option value="COMPLETED">Completed</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="milestone-owner">
                    Owner <span className="optional-label">optional</span>
                  </label>
                  <select
                    disabled={milestoneMembersLoading}
                    id="milestone-owner"
                    onChange={(event) =>
                      setMilestoneOwnerId(event.target.value)
                    }
                    value={milestoneOwnerId}
                  >
                    <option value="">Unassigned</option>
                    {editingMilestone?.owner &&
                      !milestoneMembers.some(
                        (member) => member.id === editingMilestone.owner?.id,
                      ) && (
                        <option disabled value={editingMilestone.owner.id}>
                          {editingMilestone.owner.name} (not an active project
                          member)
                        </option>
                      )}
                    {milestoneMembers.map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.name} · {member.accessRole.toLowerCase()}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {milestoneMembersLoading && (
                <p className="form-note">Loading active project members…</p>
              )}
              {milestoneMembersError && (
                <div className="task-edit-member-error" role="alert">
                  {milestoneMembersError}
                  <button
                    className="button button-secondary"
                    onClick={() =>
                      setMilestoneMembersRetry((retry) => retry + 1)
                    }
                    type="button"
                  >
                    Retry
                  </button>
                </div>
              )}

              <div className="form-row">
                <div>
                  <label htmlFor="milestone-start-date">Start date</label>
                  <input
                    id="milestone-start-date"
                    onChange={(event) =>
                      setMilestoneStartDate(event.target.value)
                    }
                    type="date"
                    value={milestoneStartDate}
                  />
                </div>
                <div>
                  <label htmlFor="milestone-due-date">Due date</label>
                  <input
                    id="milestone-due-date"
                    onChange={(event) =>
                      setMilestoneDueDate(event.target.value)
                    }
                    type="date"
                    value={milestoneDueDate}
                  />
                </div>
              </div>

              {milestoneError && (
                <p className="form-error" role="alert">
                  {milestoneError}
                </p>
              )}
              <div className="modal-actions">
                <button
                  className="button button-secondary"
                  disabled={milestoneSubmitting}
                  onClick={() => {
                    setShowMilestoneForm(false);
                    resetMilestoneForm();
                  }}
                  type="button"
                >
                  Cancel
                </button>
                <button
                  className="button button-primary"
                  disabled={
                    milestoneSubmitting ||
                    milestoneMembersLoading ||
                    Boolean(milestoneMembersError)
                  }
                  type="submit"
                >
                  {milestoneSubmitting
                    ? "Saving…"
                    : editingMilestone
                      ? "Save milestone"
                      : "Create milestone"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {taskDetailTarget && (
        <div className="modal-backdrop task-detail-backdrop">
          <section
            aria-labelledby="task-detail-heading"
            aria-modal="true"
            className="task-modal task-detail-modal"
            role="dialog"
          >
            <div className="modal-heading">
              <div>
                <span className="login-eyebrow">
                  {taskEditOpen ? "EDIT TASK" : "TASK DETAILS"}
                </span>
                <h2 id="task-detail-heading">
                  {taskEditOpen
                    ? "Edit task"
                    : (taskDetail?.title ?? "Task details")}
                </h2>
                <p>
                  {taskDetail?.project.name ?? taskDetailTarget.project.name}
                  {taskDetail?.parent &&
                    ` · Subtask of ${taskDetail.parent.title}`}
                </p>
              </div>
              {taskDetail?.canUpdate && !taskEditOpen && (
                <button
                  className="button button-secondary task-detail-edit-button"
                  onClick={() => beginTaskEdit(taskDetail)}
                  type="button"
                >
                  Edit task
                </button>
              )}
              <button
                aria-label="Close task details"
                className="modal-close"
                onClick={() => setTaskDetailTarget(null)}
                type="button"
              >
                ×
              </button>
            </div>

            {taskDetailLoading ? (
              <div className="task-detail-message" role="status">
                Loading task details…
              </div>
            ) : taskDetailError ? (
              <div className="task-detail-message" role="alert">
                <p>{taskDetailError}</p>
                <button
                  className="button button-secondary"
                  onClick={() => setTaskDetailRetry((retry) => retry + 1)}
                  type="button"
                >
                  Try again
                </button>
              </div>
            ) : taskDetail ? (
              taskEditOpen ? (
                <form
                  className="task-form task-edit-form"
                  onSubmit={submitTaskEdit}
                >
                  {taskDetailNotice && (
                    <p className="task-detail-notice" role="status">
                      {taskDetailNotice}
                    </p>
                  )}
                  <div className="task-edit-project">
                    <span>Project · fixed scope</span>
                    <strong>{taskDetail.project.name}</strong>
                    <small>
                      Project scope and permissions can’t be changed from task
                      editing.
                    </small>
                  </div>

                  <label htmlFor="edit-task-title">Name / title</label>
                  <input
                    id="edit-task-title"
                    maxLength={200}
                    onChange={(event) => setTaskEditTitle(event.target.value)}
                    required
                    value={taskEditTitle}
                  />

                  <label htmlFor="edit-task-description">Description</label>
                  <textarea
                    id="edit-task-description"
                    maxLength={5000}
                    onChange={(event) =>
                      setTaskEditDescription(event.target.value)
                    }
                    rows={4}
                    value={taskEditDescription}
                  />

                  <div className="form-row">
                    <div>
                      <label htmlFor="edit-task-status">Status</label>
                      <select
                        id="edit-task-status"
                        onChange={(event) =>
                          setTaskEditStatus(event.target.value)
                        }
                        value={taskEditStatus}
                      >
                        {taskStatuses.map((status) => (
                          <option key={status} value={status}>
                            {statusLabel(status)}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="edit-task-priority">Priority</label>
                      <select
                        id="edit-task-priority"
                        onChange={(event) =>
                          setTaskEditPriority(event.target.value)
                        }
                        value={taskEditPriority}
                      >
                        <option value="LOW">Low</option>
                        <option value="NORMAL">Normal</option>
                        <option value="HIGH">High</option>
                        <option value="URGENT">Urgent</option>
                      </select>
                    </div>
                  </div>

                  <label htmlFor="edit-task-assignee">Assignee</label>
                  <select
                    disabled={taskEditMembersLoading}
                    id="edit-task-assignee"
                    onChange={(event) =>
                      setTaskEditAssigneeId(event.target.value)
                    }
                    value={taskEditAssigneeId}
                  >
                    <option value="">Unassigned</option>
                    {taskDetail.assignee &&
                      !taskEditMembers.some(
                        (member) => member.id === taskDetail.assignee?.id,
                      ) && (
                        <option disabled value={taskDetail.assignee.id}>
                          {taskDetail.assignee.name} (not an active project
                          member)
                        </option>
                      )}
                    {taskEditMembers.map((member) => (
                      <option key={member.id} value={member.id}>
                        {member.name} · {member.accessRole.toLowerCase()}
                      </option>
                    ))}
                  </select>
                  {taskEditMembersLoading && (
                    <p className="form-note">Loading active project members…</p>
                  )}
                  {taskEditMembersError && (
                    <div className="task-edit-member-error" role="alert">
                      {taskEditMembersError}
                      <button
                        className="button button-secondary"
                        onClick={() =>
                          setTaskEditMembersRetry((retry) => retry + 1)
                        }
                        type="button"
                      >
                        Retry
                      </button>
                    </div>
                  )}

                  <div className="form-row">
                    <div>
                      <label htmlFor="edit-task-start-date">Start date</label>
                      <input
                        id="edit-task-start-date"
                        onChange={(event) =>
                          setTaskEditStartDate(event.target.value)
                        }
                        type="date"
                        value={taskEditStartDate}
                      />
                    </div>
                    <div>
                      <label htmlFor="edit-task-due-date">Due date</label>
                      <input
                        id="edit-task-due-date"
                        onChange={(event) =>
                          setTaskEditDueDate(event.target.value)
                        }
                        type="date"
                        value={taskEditDueDate}
                      />
                    </div>
                  </div>

                  {taskEditError && (
                    <p className="form-error" role="alert">
                      {taskEditError}
                    </p>
                  )}
                  <div className="modal-actions">
                    <button
                      className="button button-secondary"
                      disabled={taskEditSubmitting}
                      onClick={() => setTaskEditOpen(false)}
                      type="button"
                    >
                      Cancel
                    </button>
                    <button
                      className="button button-primary"
                      disabled={
                        taskEditSubmitting ||
                        taskEditMembersLoading ||
                        Boolean(taskEditMembersError)
                      }
                      type="submit"
                    >
                      {taskEditSubmitting ? "Saving…" : "Save changes"}
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  {taskDetailNotice && (
                    <p className="task-detail-notice" role="status">
                      {taskDetailNotice}
                    </p>
                  )}
                  <div className="task-detail-summary">
                    <span
                      className={`status-badge ${statusTone(taskDetail.status)}`}
                    >
                      {statusLabel(taskDetail.status)}
                    </span>
                    <span
                      className={`priority-badge priority-${taskDetail.priority.toLowerCase()}`}
                    >
                      {displayRole(taskDetail.priority)} priority
                    </span>
                    <span className="task-detail-updated">
                      Updated {relativeTime(taskDetail.updatedAt)}
                    </span>
                  </div>

                  <div className="task-detail-grid">
                    <div className="task-detail-main">
                      <section className="task-detail-section">
                        <div className="task-detail-section-heading">
                          <div>
                            <h3>Description</h3>
                            <p>Context and acceptance notes</p>
                          </div>
                        </div>
                        <p className="task-detail-description">
                          {taskDetail.description || "No description provided."}
                        </p>
                      </section>

                      <section className="task-detail-section">
                        <div className="task-detail-section-heading">
                          <div>
                            <h3>Subtasks</h3>
                            <p>
                              {
                                taskDetail.subtasks.filter(
                                  (subtask) => subtask.status === "DONE",
                                ).length
                              }{" "}
                              of {taskDetail.subtasks.length} completed
                            </p>
                          </div>
                          {taskDetail.canUpdate &&
                            !taskDetail.parent &&
                            !subtaskFormOpen && (
                              <button
                                className="button button-secondary subtask-add-button"
                                onClick={() => {
                                  setSubtaskError("");
                                  setSubtaskFormOpen(true);
                                }}
                                type="button"
                              >
                                Add subtask
                              </button>
                            )}
                        </div>
                        {taskDetail.subtasks.length ? (
                          <ul className="task-detail-subtasks">
                            {taskDetail.subtasks.map((subtask) => {
                              const completed = subtask.status === "DONE";
                              return (
                                <li
                                  className={completed ? "is-complete" : ""}
                                  key={subtask.id}
                                >
                                  {taskDetail.canUpdate ? (
                                    <input
                                      aria-label={`Mark ${subtask.title} as ${completed ? "not completed" : "completed"}`}
                                      checked={completed}
                                      disabled={
                                        updatingSubtaskId === subtask.id
                                      }
                                      onChange={(event) =>
                                        void toggleSubtaskCompletion(
                                          subtask,
                                          event.target.checked,
                                        )
                                      }
                                      type="checkbox"
                                    />
                                  ) : (
                                    <span
                                      aria-hidden="true"
                                      className={`subtask-check${completed ? " is-complete" : ""}`}
                                    >
                                      {completed ? "✓" : ""}
                                    </span>
                                  )}
                                  <div>
                                    <button
                                      className="task-title-link"
                                      onClick={() =>
                                        setTaskDetailTarget({
                                          id: subtask.id,
                                          project: taskDetail.project,
                                        })
                                      }
                                      type="button"
                                    >
                                      {subtask.title}
                                    </button>
                                    <small>
                                      {subtask.assignee?.name ?? "Unassigned"}
                                      {" · "}
                                      {dateLabel(
                                        subtask.dueDate,
                                        "No due date",
                                      )}
                                    </small>
                                  </div>
                                  <span
                                    className={`status-badge ${statusTone(subtask.status)}`}
                                  >
                                    {statusLabel(subtask.status)}
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        ) : (
                          <p className="task-detail-empty">
                            No subtasks are linked to this task.
                          </p>
                        )}

                        {subtaskFormOpen &&
                          taskDetail.canUpdate &&
                          !taskDetail.parent && (
                            <form
                              className="task-form subtask-form"
                              onSubmit={submitSubtask}
                            >
                              <label htmlFor="new-subtask-title">
                                Subtask title
                              </label>
                              <input
                                id="new-subtask-title"
                                maxLength={200}
                                onChange={(event) =>
                                  setSubtaskTitle(event.target.value)
                                }
                                placeholder="What needs to be done?"
                                required
                                value={subtaskTitle}
                              />

                              <label htmlFor="new-subtask-assignee">
                                Assignee{" "}
                                <span className="optional-label">optional</span>
                              </label>
                              <select
                                disabled={subtaskMembersLoading}
                                id="new-subtask-assignee"
                                onChange={(event) =>
                                  setSubtaskAssigneeId(event.target.value)
                                }
                                value={subtaskAssigneeId}
                              >
                                <option value="">Unassigned</option>
                                {subtaskMembers.map((member) => (
                                  <option key={member.id} value={member.id}>
                                    {member.name} ·{" "}
                                    {member.accessRole.toLowerCase()}
                                  </option>
                                ))}
                              </select>
                              {subtaskMembersLoading && (
                                <p className="form-note">
                                  Loading active project members…
                                </p>
                              )}
                              {subtaskMembersError && (
                                <div
                                  className="task-edit-member-error"
                                  role="alert"
                                >
                                  {subtaskMembersError}
                                  <button
                                    className="button button-secondary"
                                    onClick={() =>
                                      setSubtaskMembersRetry(
                                        (retry) => retry + 1,
                                      )
                                    }
                                    type="button"
                                  >
                                    Retry
                                  </button>
                                </div>
                              )}
                              {subtaskError && (
                                <p className="form-error" role="alert">
                                  {subtaskError}
                                </p>
                              )}
                              <div className="modal-actions">
                                <button
                                  className="button button-secondary"
                                  disabled={subtaskSubmitting}
                                  onClick={() => setSubtaskFormOpen(false)}
                                  type="button"
                                >
                                  Cancel
                                </button>
                                <button
                                  className="button button-primary"
                                  disabled={
                                    subtaskSubmitting ||
                                    subtaskMembersLoading ||
                                    Boolean(subtaskMembersError)
                                  }
                                  type="submit"
                                >
                                  {subtaskSubmitting
                                    ? "Adding…"
                                    : "Add subtask"}
                                </button>
                              </div>
                            </form>
                          )}
                      </section>

                      <section className="task-detail-section">
                        <div className="task-detail-section-heading">
                          <div>
                            <h3>Comments</h3>
                            <p>
                              {taskDetail.counts.comments}{" "}
                              {taskDetail.counts.comments === 1
                                ? "comment"
                                : "comments"}
                            </p>
                          </div>
                        </div>

                        {taskDetail.canUpdate && (
                          <form
                            className="task-form task-comment-form"
                            onSubmit={submitTaskComment}
                          >
                            <label htmlFor="new-task-comment">
                              Add a comment
                            </label>
                            <textarea
                              id="new-task-comment"
                              maxLength={2000}
                              onChange={(event) =>
                                setCommentDraft(event.target.value)
                              }
                              placeholder="Share an update or ask a question…"
                              required
                              rows={3}
                              value={commentDraft}
                            />
                            {renderMentionPicker({
                              id: "new-task-comment-mention",
                              selectedUserIds: commentMentionUserIds,
                              onAddMember: (member) => {
                                setCommentMentionUserIds((selected) =>
                                  selected.includes(member.id)
                                    ? selected
                                    : [...selected, member.id],
                                );
                                setCommentDraft((draft) =>
                                  draft.includes(`@${member.name}`)
                                    ? draft
                                    : `${draft}${draft && !draft.endsWith(" ") ? " " : ""}@${member.name} `,
                                );
                              },
                              onRemoveMember: (userId) =>
                                setCommentMentionUserIds((selected) =>
                                  selected.filter((id) => id !== userId),
                                ),
                            })}
                            <div className="modal-actions">
                              <button
                                className="button button-primary"
                                disabled={
                                  commentSubmitting ||
                                  Boolean(commentMembersError)
                                }
                                type="submit"
                              >
                                {commentSubmitting
                                  ? "Posting…"
                                  : "Post comment"}
                              </button>
                            </div>
                          </form>
                        )}

                        {taskCommentsLoading ? (
                          <p className="task-detail-empty" role="status">
                            Loading comments…
                          </p>
                        ) : taskCommentsError ? (
                          <div className="task-detail-message" role="alert">
                            <p>{taskCommentsError}</p>
                            <button
                              className="button button-secondary"
                              onClick={() =>
                                setTaskCommentRetry((retry) => retry + 1)
                              }
                              type="button"
                            >
                              Try again
                            </button>
                          </div>
                        ) : taskComments.length ? (
                          <ul className="task-comments">
                            {taskComments.map((comment) => (
                              <li className="task-comment" key={comment.id}>
                                <span
                                  aria-hidden="true"
                                  className="task-comment-avatar"
                                >
                                  {initials(comment.author.name)}
                                </span>
                                <div className="task-comment-main">
                                  <div className="task-comment-heading">
                                    <strong>{comment.author.name}</strong>
                                    <time dateTime={comment.createdAt}>
                                      {relativeTime(comment.createdAt)}
                                    </time>
                                    {comment.updatedAt !==
                                      comment.createdAt && <span>Edited</span>}
                                  </div>
                                  {editingCommentId === comment.id ? (
                                    renderCommentEditForm(comment)
                                  ) : (
                                    <>
                                      <p className="task-comment-body">
                                        {renderCommentBody(
                                          comment.body,
                                          comment.mentions,
                                        )}
                                      </p>
                                      {(taskDetail.canUpdate ||
                                        comment.canEdit ||
                                        comment.canDelete) && (
                                        <div className="task-comment-actions">
                                          {taskDetail.canUpdate && (
                                            <button
                                              className="task-comment-action"
                                              onClick={() => {
                                                setCommentError("");
                                                setReplyingCommentId(
                                                  replyingCommentId ===
                                                    comment.id
                                                    ? ""
                                                    : comment.id,
                                                );
                                                setReplyDraft("");
                                                setReplyMentionUserIds([]);
                                              }}
                                              type="button"
                                            >
                                              Reply
                                            </button>
                                          )}
                                          {comment.canEdit && (
                                            <button
                                              className="task-comment-action"
                                              onClick={() => {
                                                setCommentError("");
                                                setEditingCommentId(comment.id);
                                                setEditingCommentBody(
                                                  comment.body,
                                                );
                                              }}
                                              type="button"
                                            >
                                              Edit
                                            </button>
                                          )}
                                          {comment.canDelete && (
                                            <button
                                              className="task-comment-action is-danger"
                                              disabled={
                                                commentActionId === comment.id
                                              }
                                              onClick={() =>
                                                void deleteSelectedComment(
                                                  comment,
                                                )
                                              }
                                              type="button"
                                            >
                                              {commentActionId === comment.id
                                                ? "Deleting…"
                                                : "Delete"}
                                            </button>
                                          )}
                                        </div>
                                      )}
                                      {renderCommentReactions(comment)}
                                      {comment.replies.length > 0 && (
                                        <ul className="task-comment-replies">
                                          {comment.replies.map((reply) => (
                                            <li
                                              className="task-comment task-comment-reply"
                                              key={reply.id}
                                            >
                                              <span
                                                aria-hidden="true"
                                                className="task-comment-avatar is-reply"
                                              >
                                                {initials(reply.author.name)}
                                              </span>
                                              <div className="task-comment-main">
                                                <div className="task-comment-heading">
                                                  <strong>
                                                    {reply.author.name}
                                                  </strong>
                                                  <time
                                                    dateTime={reply.createdAt}
                                                  >
                                                    {relativeTime(
                                                      reply.createdAt,
                                                    )}
                                                  </time>
                                                  {reply.updatedAt !==
                                                    reply.createdAt && (
                                                    <span>Edited</span>
                                                  )}
                                                </div>
                                                {editingCommentId ===
                                                reply.id ? (
                                                  renderCommentEditForm(reply)
                                                ) : (
                                                  <>
                                                    <p className="task-comment-body">
                                                      {renderCommentBody(
                                                        reply.body,
                                                        reply.mentions,
                                                      )}
                                                    </p>
                                                    {(reply.canEdit ||
                                                      reply.canDelete) && (
                                                      <div className="task-comment-actions">
                                                        {reply.canEdit && (
                                                          <button
                                                            className="task-comment-action"
                                                            onClick={() => {
                                                              setCommentError(
                                                                "",
                                                              );
                                                              setEditingCommentId(
                                                                reply.id,
                                                              );
                                                              setEditingCommentBody(
                                                                reply.body,
                                                              );
                                                            }}
                                                            type="button"
                                                          >
                                                            Edit
                                                          </button>
                                                        )}
                                                        {reply.canDelete && (
                                                          <button
                                                            className="task-comment-action is-danger"
                                                            disabled={
                                                              commentActionId ===
                                                              reply.id
                                                            }
                                                            onClick={() =>
                                                              void deleteSelectedComment(
                                                                reply,
                                                              )
                                                            }
                                                            type="button"
                                                          >
                                                            {commentActionId ===
                                                            reply.id
                                                              ? "Deleting…"
                                                              : "Delete"}
                                                          </button>
                                                        )}
                                                      </div>
                                                    )}
                                                    {renderCommentReactions(
                                                      reply,
                                                    )}
                                                  </>
                                                )}
                                              </div>
                                            </li>
                                          ))}
                                        </ul>
                                      )}
                                      {replyingCommentId === comment.id &&
                                        taskDetail.canUpdate && (
                                          <form
                                            className="task-form task-comment-reply-form"
                                            onSubmit={(event) =>
                                              submitTaskCommentReply(
                                                event,
                                                comment,
                                              )
                                            }
                                          >
                                            <label
                                              htmlFor={`reply-comment-${comment.id}`}
                                            >
                                              Reply to {comment.author.name}
                                            </label>
                                            <textarea
                                              id={`reply-comment-${comment.id}`}
                                              maxLength={2000}
                                              onChange={(event) =>
                                                setReplyDraft(
                                                  event.target.value,
                                                )
                                              }
                                              placeholder="Write a reply…"
                                              required
                                              rows={3}
                                              value={replyDraft}
                                            />
                                            {renderMentionPicker({
                                              id: `reply-comment-mention-${comment.id}`,
                                              selectedUserIds:
                                                replyMentionUserIds,
                                              onAddMember: (member) => {
                                                setReplyMentionUserIds(
                                                  (selected) =>
                                                    selected.includes(member.id)
                                                      ? selected
                                                      : [
                                                          ...selected,
                                                          member.id,
                                                        ],
                                                );
                                                setReplyDraft((draft) =>
                                                  draft.includes(
                                                    `@${member.name}`,
                                                  )
                                                    ? draft
                                                    : `${draft}${draft && !draft.endsWith(" ") ? " " : ""}@${member.name} `,
                                                );
                                              },
                                              onRemoveMember: (userId) =>
                                                setReplyMentionUserIds(
                                                  (selected) =>
                                                    selected.filter(
                                                      (id) => id !== userId,
                                                    ),
                                                ),
                                            })}
                                            <div className="modal-actions">
                                              <button
                                                className="button button-secondary"
                                                disabled={replySubmitting}
                                                onClick={() => {
                                                  setReplyingCommentId("");
                                                  setReplyDraft("");
                                                  setReplyMentionUserIds([]);
                                                }}
                                                type="button"
                                              >
                                                Cancel
                                              </button>
                                              <button
                                                className="button button-primary"
                                                disabled={
                                                  replySubmitting ||
                                                  Boolean(commentMembersError)
                                                }
                                                type="submit"
                                              >
                                                {replySubmitting
                                                  ? "Posting…"
                                                  : "Post reply"}
                                              </button>
                                            </div>
                                          </form>
                                        )}
                                    </>
                                  )}
                                </div>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="task-detail-empty">No comments yet.</p>
                        )}
                        {commentError && (
                          <p className="form-error" role="alert">
                            {commentError}
                          </p>
                        )}
                      </section>

                      <section className="task-detail-section">
                        <div className="task-detail-section-heading">
                          <div>
                            <h3>Attachments</h3>
                            <p>
                              {taskDetail.counts.attachments}{" "}
                              {taskDetail.counts.attachments === 1
                                ? "file"
                                : "files"}
                            </p>
                          </div>
                        </div>

                        {taskDetail.canUpdate && (
                          <form
                            className="task-form task-attachment-form"
                            onSubmit={submitTaskAttachment}
                          >
                            <label htmlFor="task-attachment-file">
                              Upload attachment
                            </label>
                            <input
                              accept=".pdf,.zip,.png,.jpg,.jpeg,.gif,.webp,.csv,.txt"
                              id="task-attachment-file"
                              onChange={(event) =>
                                setAttachmentFile(
                                  event.target.files?.[0] ?? null,
                                )
                              }
                              required
                              type="file"
                            />
                            <p className="form-note">
                              PDF, ZIP, PNG, JPEG, GIF, WebP, CSV, or plain text
                              up to 10 MB.
                            </p>
                            <div className="modal-actions">
                              <button
                                className="button button-primary"
                                disabled={
                                  attachmentSubmitting || !attachmentFile
                                }
                                type="submit"
                              >
                                {attachmentSubmitting
                                  ? "Uploading…"
                                  : "Upload attachment"}
                              </button>
                            </div>
                          </form>
                        )}

                        {taskAttachmentsLoading ? (
                          <p className="task-detail-empty" role="status">
                            Loading attachments…
                          </p>
                        ) : taskAttachmentsError ? (
                          <div className="task-detail-message" role="alert">
                            <p>{taskAttachmentsError}</p>
                            <button
                              className="button button-secondary"
                              onClick={() =>
                                setTaskAttachmentRetry((retry) => retry + 1)
                              }
                              type="button"
                            >
                              Try again
                            </button>
                          </div>
                        ) : taskAttachments.length ? (
                          <ul className="task-attachments">
                            {taskAttachments.map((attachment) => {
                              const previewable =
                                attachment.contentType === "application/pdf" ||
                                attachment.contentType.startsWith("image/") ||
                                attachment.contentType === "text/plain";
                              return (
                                <li
                                  className="task-attachment"
                                  key={attachment.id}
                                >
                                  <span
                                    aria-hidden="true"
                                    className="task-attachment-icon"
                                  >
                                    {attachment.contentType.startsWith("image/")
                                      ? "IMG"
                                      : attachment.contentType ===
                                          "application/pdf"
                                        ? "PDF"
                                        : "FILE"}
                                  </span>
                                  <div className="task-attachment-main">
                                    <strong>{attachment.fileName}</strong>
                                    <small>
                                      {attachment.uploadedBy.name}
                                      {" · "}
                                      {formatFileSize(attachment.sizeBytes)}
                                      {" · "}
                                      {relativeTime(attachment.createdAt)}
                                    </small>
                                    <div className="task-attachment-actions">
                                      {previewable && (
                                        <button
                                          className="button button-secondary"
                                          onClick={() =>
                                            void openTaskAttachment(
                                              attachment,
                                              true,
                                            )
                                          }
                                          type="button"
                                        >
                                          Preview
                                        </button>
                                      )}
                                      <button
                                        className="button button-secondary"
                                        onClick={() =>
                                          void openTaskAttachment(
                                            attachment,
                                            false,
                                          )
                                        }
                                        type="button"
                                      >
                                        Download
                                      </button>
                                      {attachment.canDelete && (
                                        <button
                                          className="button button-secondary is-danger"
                                          disabled={
                                            deletingAttachmentId ===
                                            attachment.id
                                          }
                                          onClick={() =>
                                            void deleteSelectedAttachment(
                                              attachment,
                                            )
                                          }
                                          type="button"
                                        >
                                          {deletingAttachmentId ===
                                          attachment.id
                                            ? "Deleting…"
                                            : "Delete"}
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        ) : (
                          <p className="task-detail-empty">
                            No attachments have been uploaded.
                          </p>
                        )}
                        {attachmentError && (
                          <p className="form-error" role="alert">
                            {attachmentError}
                          </p>
                        )}
                      </section>

                      <section className="task-detail-section">
                        <div className="task-detail-section-heading">
                          <div>
                            <h3>Recent activity</h3>
                            <p>Latest task changes and events</p>
                          </div>
                        </div>
                        {taskDetail.activity.length ? (
                          <ol className="task-detail-timeline">
                            {taskDetail.activity.map((event) => (
                              <li key={event.id}>
                                <span
                                  aria-hidden="true"
                                  className="task-detail-timeline-marker"
                                />
                                <div>
                                  <p>
                                    <strong>
                                      {event.actor?.name ?? "WorkSphere"}
                                    </strong>{" "}
                                    {activityDescription(event.action)}
                                  </p>
                                  <time dateTime={event.createdAt}>
                                    {relativeTime(event.createdAt)}
                                  </time>
                                </div>
                              </li>
                            ))}
                          </ol>
                        ) : (
                          <p className="task-detail-empty">
                            No activity has been recorded for this task.
                          </p>
                        )}
                      </section>
                    </div>

                    <aside
                      aria-label="Task properties"
                      className="task-detail-sidebar"
                    >
                      <h3>Details &amp; quick reference</h3>
                      <dl>
                        <div>
                          <dt>Assignee</dt>
                          <dd>
                            {taskDetail.assignee?.name ?? "Unassigned"}
                            {taskDetail.assignee && (
                              <small>{taskDetail.assignee.email}</small>
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt>Start date</dt>
                          <dd>{dateLabel(taskDetail.startDate, "Not set")}</dd>
                        </div>
                        <div>
                          <dt>Due date</dt>
                          <dd>{dateLabel(taskDetail.dueDate, "Not set")}</dd>
                        </div>
                        <div>
                          <dt>Created by</dt>
                          <dd>{taskDetail.createdBy.name}</dd>
                        </div>
                        <div>
                          <dt>Created</dt>
                          <dd>{dateLabel(taskDetail.createdAt)}</dd>
                        </div>
                        <div>
                          <dt>Comments &amp; files</dt>
                          <dd>
                            {taskDetail.counts.comments} comments ·{" "}
                            {taskDetail.counts.attachments} attachments
                          </dd>
                        </div>
                      </dl>
                      <p className="task-detail-access-note">
                        {taskDetail.canUpdate
                          ? "You can update this task in this project."
                          : "You have read-only access to this task."}
                      </p>
                    </aside>
                  </div>
                </>
              )
            ) : null}
          </section>
        </div>
      )}
    </div>
  );
}

function PortfolioStat({
  label,
  count,
  tone,
}: {
  label: string;
  count: number;
  tone: string;
}) {
  return (
    <article className="stat-card">
      <div className="stat-topline">
        <span>{label}</span>
        <span className={`stat-icon icon-${tone}`} aria-hidden="true">
          ▣
        </span>
      </div>
      <strong className="stat-value">{count}</strong>
      <span className="stat-note">In this organization</span>
    </article>
  );
}

function LegendRow({
  label,
  color,
  count,
}: {
  label: string;
  color: string;
  count: number;
}) {
  return (
    <div className="legend-row">
      <span className={`legend-dot ${color}`} />
      <span>{label}</span>
      <strong>{count}</strong>
    </div>
  );
}

function EmptyState({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="empty-state">
      <span aria-hidden="true">◌</span>
      <strong>{title}</strong>
      <p>{detail}</p>
    </div>
  );
}

function CalendarTaskCard({
  task,
  onOpenDetails,
  onReschedule,
}: {
  task: BoardTask;
  onOpenDetails: (task: TaskDetailTarget) => void;
  onReschedule: (task: DueDateUpdateTarget, dueDate: string | null) => void;
}) {
  return (
    <article
      className={`calendar-task-card${task.canUpdate ? " is-draggable" : ""}`}
      draggable={task.canUpdate}
      onDragStart={(event) => {
        event.dataTransfer.setData("text/plain", task.id);
        event.dataTransfer.effectAllowed = "move";
      }}
    >
      <div className="calendar-task-heading">
        <span className={`kanban-status-dot ${statusTone(task.status)}`} />
        <button
          className="task-title-link"
          onClick={() => onOpenDetails(task)}
          type="button"
        >
          {task.title}
        </button>
      </div>
      <div className="calendar-task-meta">
        <span
          className={`priority-badge priority-${task.priority.toLowerCase()}`}
        >
          {displayRole(task.priority)}
        </span>
        <span title={task.assignee?.name ?? "Unassigned"}>
          {task.assignee ? initials(task.assignee.name) : "—"}
        </span>
      </div>
      <label className="calendar-reschedule-control">
        <span className="visually-hidden">Due date for {task.title}</span>
        <input
          aria-label={`Reschedule ${task.title}`}
          disabled={!task.canUpdate}
          onChange={(event) => onReschedule(task, event.target.value || null)}
          type="date"
          value={task.dueDate?.slice(0, 10) ?? ""}
        />
      </label>
    </article>
  );
}

export default function Home() {
  const router = useRouter();
  const [screen, setScreen] = useState<Screen>("checking");
  const [inviteToken, setInviteToken] = useState<string | null>(() =>
    typeof window === "undefined"
      ? null
      : new URLSearchParams(window.location.search).get("invite"),
  );
  const [view, setView] = useState<WorkspaceView>("overview");
  const [realtimeVersion, setRealtimeVersion] = useState(0);
  const [user, setUser] = useState<AuthUser | null>(null);
  const deepLinkApplied = useRef(false);

  // Support direct links such as /?view=settings. Backend authorization is
  // authoritative for every view; this only restores the requested view
  // after sign-in.
  useEffect(() => {
    if (deepLinkApplied.current || !user) return;
    deepLinkApplied.current = true;
    const requested = new URLSearchParams(window.location.search).get("view");
    const allowedViews: WorkspaceView[] = [
      "overview",
      "projects",
      "tasks",
      "board",
      "list",
      "calendar",
      "milestones",
      "members",
      "teams",
      "analytics",
      "notifications",
      "automations",
      "integrations",
      "reports",
      "settings",
      "audit",
    ];
    if (requested && allowedViews.includes(requested as WorkspaceView)) {
      setView(requested as WorkspaceView);
    }
  }, [user]);

  useEffect(() => {
    if (screen !== "dashboard" || !user || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.hash = "";
    if (view === "overview") {
      url.searchParams.delete("view");
    } else {
      url.searchParams.set("view", view);
    }
    const nextUrl = `${url.pathname}${url.search}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (currentUrl !== nextUrl) {
      window.history.replaceState(null, "", nextUrl);
    }
  }, [screen, user, view]);
  const [token, setToken] = useState("");
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState("");
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [boardProjectId, setBoardProjectId] = useState("");
  const [boardTasks, setBoardTasks] = useState<BoardTask[]>([]);
  const [calendarTasks, setCalendarTasks] = useState<BoardTask[]>([]);
  const [myTasksData, setMyTasksData] = useState<MyTasksData>(emptyMyTasks);
  const [loading, setLoading] = useState(false);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [boardLoading, setBoardLoading] = useState(false);
  const [calendarLoading, setCalendarLoading] = useState(false);
  const [error, setError] = useState("");
  const selectedOrganization = organizations.find(
    (organization) => organization.id === organizationId,
  );
  const canCreateProject =
    selectedOrganization?.role === "OWNER" ||
    selectedOrganization?.role === "PROJECT_MANAGER";

  const loadDashboard = useCallback(
    async (accessToken: string, selectedOrganizationId: string) => {
      setLoading(true);
      setError("");
      try {
        const data = await api.dashboard(accessToken, selectedOrganizationId);
        setDashboard(data);
      } catch (cause) {
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not load workspace data.",
        );
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  const loadMyTasks = useCallback(
    async (accessToken: string, selectedOrganizationId: string) => {
      setTasksLoading(true);
      setError("");
      try {
        setMyTasksData(await api.myTasks(accessToken, selectedOrganizationId));
      } catch (cause) {
        setError(
          cause instanceof Error ? cause.message : "Could not load your tasks.",
        );
        setMyTasksData(emptyMyTasks);
      } finally {
        setTasksLoading(false);
      }
    },
    [],
  );

  const loadBoardTasks = useCallback(
    async (
      accessToken: string,
      selectedOrganizationId: string,
      selectedProjectId: string,
    ) => {
      if (!selectedProjectId) {
        setBoardTasks([]);
        return;
      }
      setBoardLoading(true);
      setError("");
      try {
        const response = await api.projectTasks(
          accessToken,
          selectedOrganizationId,
          selectedProjectId,
        );
        setBoardTasks(response.tasks);
      } catch (cause) {
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not load project tasks.",
        );
        setBoardTasks([]);
      } finally {
        setBoardLoading(false);
      }
    },
    [],
  );

  const loadCalendarTasks = useCallback(
    async (
      accessToken: string,
      selectedOrganizationId: string,
      projectRecords?: ProjectRecord[],
    ) => {
      setCalendarLoading(true);
      setError("");
      try {
        const accessibleProjects =
          projectRecords ??
          (await api.projects(accessToken, selectedOrganizationId)).projects;
        setProjects(accessibleProjects);
        const taskResponses = await Promise.all(
          accessibleProjects.map((project) =>
            api.projectTasks(accessToken, selectedOrganizationId, project.id),
          ),
        );
        setCalendarTasks(taskResponses.flatMap((response) => response.tasks));
      } catch (cause) {
        setCalendarTasks([]);
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not load calendar tasks.",
        );
      } finally {
        setCalendarLoading(false);
      }
    },
    [],
  );

  const loadWorkspace = useCallback(
    async (accessToken: string, authUser: AuthUser) => {
      setToken(accessToken);
      setUser(authUser);
      setView("overview");
      setProjects([]);
      setCalendarTasks([]);
      setBoardProjectId("");
      setBoardTasks([]);
      setMyTasksData(emptyMyTasks);
      try {
        const response = await api.organizations(accessToken);
        setOrganizations(response.organizations);
        const firstOrganization = response.organizations[0];
        if (firstOrganization) {
          setOrganizationId(firstOrganization.id);
          await loadDashboard(accessToken, firstOrganization.id);
        } else {
          setDashboard(null);
        }
        setScreen("dashboard");
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 401) {
          setScreen("login");
        }
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not load your organizations.",
        );
      }
    },
    [loadDashboard],
  );

  useEffect(() => {
    let cancelled = false;
    refreshSession().then(async (auth) => {
      if (cancelled) return;
      if (auth) {
        await loadWorkspace(auth.accessToken, auth.user);
        if (!cancelled && inviteToken) setScreen("invite");
      } else if (inviteToken) {
        setScreen("invite");
      } else {
        setScreen("login");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [inviteToken, loadWorkspace]);

  useEffect(() => {
    if (screen !== "dashboard" || !token) return;
    const timer = window.setTimeout(
      () => {
        refreshSession().then((auth) => {
          if (auth) setToken(auth.accessToken);
        });
      },
      14 * 60 * 1000,
    );
    return () => window.clearTimeout(timer);
  }, [screen, token]);

  useEffect(() => {
    if (screen !== "dashboard" || !token || !organizationId) return;
    let cancelled = false;
    let source: EventSource | null = null;
    let refreshTimer: number | undefined;
    let reconnectTimer: number | undefined;

    const scheduleRefresh = () => {
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
        if (cancelled) return;
        setRealtimeVersion((version) => version + 1);
        void loadDashboard(token, organizationId);
        if (view === "tasks") void loadMyTasks(token, organizationId);
        if ((view === "board" || view === "list") && boardProjectId)
          void loadBoardTasks(token, organizationId, boardProjectId);
        if (view === "calendar") void loadCalendarTasks(token, organizationId);
        if (view === "projects" || view === "milestones") {
          void api
            .projects(token, organizationId)
            .then((response) => setProjects(response.projects))
            .catch(() => undefined);
        }
      }, 350);
    };

    const eventTypes = [
      "TASK_CREATED",
      "TASK_UPDATED",
      "TASK_STATUS_CHANGED",
      "TASK_ASSIGNED",
      "TASK_COMPLETED",
      "TASK_BULK_UPDATED",
      "TASK_COMMENT_ADDED",
      "ATTACHMENT_ADDED",
      "ATTACHMENT_DELETED",
      "MILESTONE_CREATED",
      "MILESTONE_UPDATED",
      "PROJECT_UPDATED",
    ];

    const connect = async () => {
      if (cancelled) return;
      try {
        const { ticket } = await api.createRealtimeTicket(
          token,
          organizationId,
        );
        if (cancelled) return;
        source = new EventSource(
          `${API_BASE_URL}/organizations/${organizationId}/events?ticket=${encodeURIComponent(ticket)}`,
        );
        for (const type of eventTypes) {
          source.addEventListener(type, scheduleRefresh);
        }
        source.onmessage = scheduleRefresh;
        source.onerror = () => {
          source?.close();
          source = null;
          if (!cancelled) {
            reconnectTimer = window.setTimeout(connect, 3000);
          }
        };
      } catch {
        if (!cancelled) {
          reconnectTimer = window.setTimeout(connect, 3000);
        }
      }
    };

    void connect();
    return () => {
      cancelled = true;
      window.clearTimeout(refreshTimer);
      window.clearTimeout(reconnectTimer);
      source?.close();
    };
  }, [
    boardProjectId,
    loadBoardTasks,
    loadCalendarTasks,
    loadDashboard,
    loadMyTasks,
    organizationId,
    screen,
    token,
    view,
  ]);

  async function handleLogin(email: string, password: string) {
    const auth = await api.login(email, password);
    await loadWorkspace(auth.accessToken, auth.user);
  }

  function clearInviteToken() {
    setInviteToken(null);
    window.history.replaceState({}, "", window.location.pathname);
  }

  function handleBackFromInvite() {
    clearInviteToken();
    setScreen(user ? "dashboard" : "login");
  }

  async function handleAcceptInvitationAuthenticated() {
    if (!inviteToken) throw new Error("This invitation is missing its token.");
    await api.acceptInvitationAuthenticated(token, inviteToken);
    clearInviteToken();
    const auth = await refreshSession();
    if (auth) await loadWorkspace(auth.accessToken, auth.user);
    else setScreen("login");
  }

  async function handleAcceptInvitationNewUser(name: string, password: string) {
    if (!inviteToken) throw new Error("This invitation is missing its token.");
    const auth = await api.acceptInvitation(inviteToken, name, password);
    clearInviteToken();
    await loadWorkspace(auth.accessToken, auth.user);
  }

  async function handleLogout() {
    clearInviteToken();
    await api.logout();
    setToken("");
    setUser(null);
    setOrganizations([]);
    setOrganizationId("");
    setDashboard(null);
    setProjects([]);
    setCalendarTasks([]);
    setBoardProjectId("");
    setBoardTasks([]);
    setMyTasksData(emptyMyTasks);
    setView("overview");
    setError("");
    setScreen("login");
    router.replace("/login");
  }

  async function handleUpdateProfile(name: string) {
    const response = await api.updateProfile(token, name);
    setUser(response.user);
    if (organizationId) {
      await loadDashboard(token, organizationId);
    }
  }

  async function handleOrganizationSelect(nextOrganizationId: string) {
    setOrganizationId(nextOrganizationId);
    await loadDashboard(token, nextOrganizationId);
    if (view === "projects") {
      setProjectsLoading(true);
      try {
        const response = await api.projects(token, nextOrganizationId);
        setProjects(response.projects);
      } catch (cause) {
        setError(
          cause instanceof Error ? cause.message : "Could not load projects.",
        );
      } finally {
        setProjectsLoading(false);
      }
    }
    if (view === "tasks") await loadMyTasks(token, nextOrganizationId);
    if (view === "board" || view === "list") {
      setProjectsLoading(true);
      try {
        const response = await api.projects(token, nextOrganizationId);
        setProjects(response.projects);
        const firstProject =
        response.projects.find((item) => item.status === "ACTIVE") ??
        response.projects[0];
        setBoardProjectId(firstProject?.id ?? "");
        if (firstProject)
          await loadBoardTasks(token, nextOrganizationId, firstProject.id);
        else setBoardTasks([]);
      } catch (cause) {
        setError(
          cause instanceof Error ? cause.message : "Could not load projects.",
        );
      } finally {
        setProjectsLoading(false);
      }
    }
    if (view === "calendar") await loadCalendarTasks(token, nextOrganizationId);
  }

  async function handleOpenProjects() {
    setProjectsLoading(true);
    setError("");
    try {
      const response = await api.projects(token, organizationId);
      setProjects(response.projects);
      setView("projects");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not load projects.",
      );
    } finally {
      setProjectsLoading(false);
    }
  }

  async function handleOpenTasks() {
    setView("tasks");
    await loadMyTasks(token, organizationId);
  }

  async function openProjectTaskView(nextView: "board" | "list") {
    setProjectsLoading(true);
    setError("");
    try {
      const response = await api.projects(token, organizationId);
      setProjects(response.projects);
      const firstProject =
        response.projects.find((item) => item.status === "ACTIVE") ??
        response.projects[0];
      setBoardProjectId(firstProject?.id ?? "");
      setView(nextView);
      if (firstProject)
        await loadBoardTasks(token, organizationId, firstProject.id);
      else setBoardTasks([]);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not load projects.",
      );
    } finally {
      setProjectsLoading(false);
    }
  }

  async function handleOpenBoard() {
    await openProjectTaskView("board");
  }

  async function handleOpenTaskList() {
    await openProjectTaskView("list");
  }

  async function handleOpenCalendar() {
    setView("calendar");
    await loadCalendarTasks(token, organizationId);
  }

  async function handleSelectBoardProject(projectId: string) {
    setBoardProjectId(projectId);
    await loadBoardTasks(token, organizationId, projectId);
  }

  async function handleCreateProject(data: {
    name: string;
    description?: string;
    startDate?: string;
    dueDate?: string;
  }) {
    await api.createProject(token, organizationId, data);
    const response = await api.projects(token, organizationId);
    setProjects(response.projects);
    await loadDashboard(token, organizationId);
  }

  async function handleCreateTask(projectId: string, task: CreateTaskInput) {
    await api.createTask(token, organizationId, projectId, task);
    await loadDashboard(token, organizationId);
    if ((view === "board" || view === "list") && projectId === boardProjectId)
      await loadBoardTasks(token, organizationId, projectId);
    if (view === "calendar") await loadCalendarTasks(token, organizationId);
  }

  const handleLoadProjectMembers = useCallback(
    async (projectId: string) => {
      const response = await api.projectMembers(
        token,
        organizationId,
        projectId,
      );
      return response.members;
    },
    [organizationId, token],
  );

  const handleLoadTaskDetails = useCallback(
    async (task: TaskDetailTarget) => {
      const response = await api.taskDetails(
        token,
        organizationId,
        task.project.id,
        task.id,
      );
      return response.task;
    },
    [organizationId, token],
  );

  async function handleUpdateTaskDetails(
    task: TaskDetail,
    data: TaskEditInput,
  ) {
    try {
      await api.updateTask(
        token,
        organizationId,
        task.project.id,
        task.id,
        data,
        task.version,
      );
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        await loadDashboard(token, organizationId);
        if (view === "tasks") await loadMyTasks(token, organizationId);
        if (view === "board" || view === "list")
          await loadBoardTasks(token, organizationId, boardProjectId);
        if (view === "calendar") await loadCalendarTasks(token, organizationId);
      }
      throw cause;
    }

    await loadDashboard(token, organizationId);
    if (view === "tasks") await loadMyTasks(token, organizationId);
    if (view === "board" || view === "list")
      await loadBoardTasks(token, organizationId, boardProjectId);
    if (view === "calendar") await loadCalendarTasks(token, organizationId);
  }

  async function handleCreateSubtask(
    task: TaskDetail,
    data: CreateSubtaskInput,
  ) {
    await api.createSubtask(
      token,
      organizationId,
      task.project.id,
      task.id,
      data,
    );
    await loadDashboard(token, organizationId);
    if (view === "tasks") await loadMyTasks(token, organizationId);
    if (view === "board" || view === "list")
      await loadBoardTasks(token, organizationId, boardProjectId);
    if (view === "calendar") await loadCalendarTasks(token, organizationId);
  }

  async function handleUpdateSubtaskStatus(
    task: TaskDetail,
    subtask: TaskSubtask,
    status: "TODO" | "DONE",
  ) {
    try {
      await api.updateSubtaskStatus(
        token,
        organizationId,
        task.project.id,
        task.id,
        subtask.id,
        status,
        subtask.version,
      );
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        await loadDashboard(token, organizationId);
        if (view === "tasks") await loadMyTasks(token, organizationId);
        if (view === "board" || view === "list")
          await loadBoardTasks(token, organizationId, boardProjectId);
        if (view === "calendar") await loadCalendarTasks(token, organizationId);
      }
      throw cause;
    }

    await loadDashboard(token, organizationId);
    if (view === "tasks") await loadMyTasks(token, organizationId);
    if (view === "board" || view === "list")
      await loadBoardTasks(token, organizationId, boardProjectId);
    if (view === "calendar") await loadCalendarTasks(token, organizationId);
  }

  const handleLoadTaskComments = useCallback(
    async (task: TaskDetailTarget) => {
      const response = await api.taskComments(
        token,
        organizationId,
        task.project.id,
        task.id,
      );
      return response.comments;
    },
    [organizationId, token],
  );

  async function refreshTaskViews(projectId: string) {
    await loadDashboard(token, organizationId);
    if (view === "tasks") await loadMyTasks(token, organizationId);
    if (view === "board" || view === "list")
      await loadBoardTasks(token, organizationId, projectId);
    if (view === "calendar") await loadCalendarTasks(token, organizationId);
  }

  async function handleCreateTaskComment(
    task: TaskDetail,
    data: CreateTaskCommentInput,
  ) {
    await api.createTaskComment(
      token,
      organizationId,
      task.project.id,
      task.id,
      data,
    );
    await refreshTaskViews(task.project.id);
  }

  async function handleSetTaskCommentReaction(
    task: TaskDetail,
    commentId: string,
    emoji: string,
  ) {
    await api.setTaskCommentReaction(
      token,
      organizationId,
      task.project.id,
      task.id,
      commentId,
      emoji,
    );
  }

  async function handleRemoveTaskCommentReaction(
    task: TaskDetail,
    commentId: string,
    emoji: string,
  ) {
    await api.removeTaskCommentReaction(
      token,
      organizationId,
      task.project.id,
      task.id,
      commentId,
      emoji,
    );
  }

  async function handleUpdateTaskComment(
    task: TaskDetail,
    commentId: string,
    body: string,
  ) {
    await api.updateTaskComment(
      token,
      organizationId,
      task.project.id,
      task.id,
      commentId,
      body,
    );
  }

  async function handleDeleteTaskComment(task: TaskDetail, commentId: string) {
    await api.deleteTaskComment(
      token,
      organizationId,
      task.project.id,
      task.id,
      commentId,
    );
    await refreshTaskViews(task.project.id);
  }

  const handleLoadTaskAttachments = useCallback(
    async (task: TaskDetailTarget) => {
      const response = await api.taskAttachments(
        token,
        organizationId,
        task.project.id,
        task.id,
      );
      return response.attachments;
    },
    [organizationId, token],
  );

  async function handleUploadTaskAttachment(task: TaskDetail, file: File) {
    await api.uploadTaskAttachment(
      token,
      organizationId,
      task.project.id,
      task.id,
      file,
    );
    await refreshTaskViews(task.project.id);
  }

  async function handleDownloadTaskAttachment(
    task: TaskDetail,
    attachmentId: string,
    inline: boolean,
  ) {
    return api.downloadTaskAttachment(
      token,
      organizationId,
      task.project.id,
      task.id,
      attachmentId,
      inline,
    );
  }

  async function handleDeleteTaskAttachment(
    task: TaskDetail,
    attachmentId: string,
  ) {
    await api.deleteTaskAttachment(
      token,
      organizationId,
      task.project.id,
      task.id,
      attachmentId,
    );
    await refreshTaskViews(task.project.id);
  }

  const handleLoadMilestones = useCallback(
    async (projectId: string) => {
      return api.milestones(token, organizationId, projectId);
    },
    [organizationId, token],
  );

  async function handleCreateMilestone(
    projectId: string,
    data: MilestoneInput,
  ) {
    await api.createMilestone(token, organizationId, projectId, data);
    await loadDashboard(token, organizationId);
  }

  async function handleUpdateMilestone(
    milestone: Milestone,
    data: MilestoneInput,
  ) {
    try {
      await api.updateMilestone(
        token,
        organizationId,
        milestone.project.id,
        milestone.id,
        data,
        milestone.version,
      );
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        await loadDashboard(token, organizationId);
      }
      throw cause;
    }
    await loadDashboard(token, organizationId);
  }

  async function handleDeleteMilestone(milestone: Milestone) {
    await api.deleteMilestone(
      token,
      organizationId,
      milestone.project.id,
      milestone.id,
    );
    await loadDashboard(token, organizationId);
  }

  async function handleOpenMilestones() {
    setView("milestones");
  }

  async function refreshProjectsAndDashboard() {
    const response = await api.projects(token, organizationId);
    setProjects(response.projects);
    await loadDashboard(token, organizationId);
  }

  async function handleUpdateProject(
    project: ProjectRecord,
    data: ProjectUpdateInput,
  ) {
    try {
      await api.updateProject(
        token,
        organizationId,
        project.id,
        data,
        project.version,
      );
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        await refreshProjectsAndDashboard();
      }
      throw cause;
    }
    await refreshProjectsAndDashboard();
  }

  const handleLoadProjectMemberships = useCallback(
    async (projectId: string) => {
      return api.projectMemberships(token, organizationId, projectId);
    },
    [organizationId, token],
  );

  async function handleAddProjectMember(
    projectId: string,
    userId: string,
    accessRole: string,
  ) {
    await api.addProjectMember(
      token,
      organizationId,
      projectId,
      userId,
      accessRole,
    );
    await refreshProjectsAndDashboard();
  }

  async function handleUpdateProjectMember(
    projectId: string,
    userId: string,
    accessRole: string,
  ) {
    await api.updateProjectMember(
      token,
      organizationId,
      projectId,
      userId,
      accessRole,
    );
    await refreshProjectsAndDashboard();
  }

  async function handleRemoveProjectMember(projectId: string, userId: string) {
    await api.removeProjectMember(token, organizationId, projectId, userId);
    await refreshProjectsAndDashboard();
  }

  const handleLoadOrganizationDirectory = useCallback(async () => {
    const membersResponse = await api.organizationMembers(
      token,
      organizationId,
    );
    let invitations: OrganizationInvitation[] = [];
    try {
      const invitationsResponse = await api.organizationInvitations(
        token,
        organizationId,
      );
      invitations = invitationsResponse.invitations;
    } catch (cause) {
      if (!(cause instanceof ApiError && cause.status === 403)) throw cause;
    }
    return { members: membersResponse.members, invitations };
  }, [organizationId, token]);

  async function handleUpdateOrganizationMember(
    userId: string,
    data: { role?: string; status?: string },
  ) {
    await api.updateOrganizationMember(token, organizationId, userId, data);
    const organizationsResponse = await api.organizations(token);
    setOrganizations(organizationsResponse.organizations);
    await loadDashboard(token, organizationId);
  }

  async function handleCreateOrganizationInvitation(data: {
    email: string;
    role: string;
  }) {
    return api.createOrganizationInvitation(token, organizationId, data);
  }

  async function handleResendOrganizationInvitation(invitationId: string) {
    return api.resendOrganizationInvitation(
      token,
      organizationId,
      invitationId,
    );
  }

  async function handleRevokeOrganizationInvitation(invitationId: string) {
    await api.revokeOrganizationInvitation(token, organizationId, invitationId);
  }

  async function handleOpenMembers() {
    setView("members");
  }

  const handleLoadTeams = useCallback(async () => {
    return api.teams(token, organizationId);
  }, [organizationId, token]);

  async function handleCreateTeam(data: TeamInput) {
    await api.createTeam(token, organizationId, data);
  }

  async function handleUpdateTeam(team: TeamRecord, data: TeamInput) {
    await api.updateTeam(token, organizationId, team.id, data, team.version);
  }

  async function handleDeleteTeam(team: TeamRecord) {
    await api.deleteTeam(token, organizationId, team.id);
  }

  async function handleAddTeamMember(teamId: string, userId: string) {
    await api.addTeamMember(token, organizationId, teamId, userId);
  }

  async function handleRemoveTeamMember(teamId: string, userId: string) {
    await api.removeTeamMember(token, organizationId, teamId, userId);
  }

  async function handleOpenTeams() {
    setView("teams");
  }

  const handleLoadAnalytics = useCallback(
    async (rangeDays: number) => {
      return api.analytics(token, organizationId, rangeDays);
    },
    [organizationId, token],
  );

  async function handleOpenAnalytics() {
    setView("analytics");
  }

  const handleLoadNotifications = useCallback(
    async (unreadOnly: boolean) => {
      const response = await api.notifications(
        token,
        organizationId,
        unreadOnly,
      );
      return response.notifications;
    },
    [organizationId, token],
  );

  const handleLoadUnreadNotificationCount = useCallback(async () => {
    const response = await api.unreadNotificationCount(token, organizationId);
    return response.count;
  }, [organizationId, token]);

  async function handleMarkNotificationRead(notificationId: string) {
    await api.markNotificationRead(token, organizationId, notificationId);
  }

  async function handleMarkAllNotificationsRead() {
    await api.markAllNotificationsRead(token, organizationId);
  }

  async function handleOpenNotifications() {
    setView("notifications");
  }

  const handleLoadWorkflows = useCallback(async () => {
    const [workflowsResponse, executionsResponse] = await Promise.all([
      api.workflows(token, organizationId),
      api.workflowExecutions(token, organizationId),
    ]);
    return {
      workflows: workflowsResponse.workflows,
      executions: executionsResponse.executions,
    };
  }, [organizationId, token]);

  async function handleCreateWorkflow(data: {
    name: string;
    event: string;
    enabled?: boolean;
    conditions: Record<string, string>;
    actions: WorkflowActionInput[];
  }) {
    await api.createWorkflow(token, organizationId, data);
  }

  async function handleUpdateWorkflow(
    workflow: WorkflowRuleRecord,
    data: {
      name: string;
      event: string;
      enabled?: boolean;
      conditions: Record<string, string>;
      actions: WorkflowActionInput[];
    },
  ) {
    await api.updateWorkflow(
      token,
      organizationId,
      workflow.id,
      data,
      workflow.version,
    );
  }

  async function handleDeleteWorkflow(workflow: WorkflowRuleRecord) {
    await api.deleteWorkflow(token, organizationId, workflow.id);
  }

  async function handleRetryWorkflowExecution(executionId: string) {
    await api.retryWorkflowExecution(token, organizationId, executionId);
  }

  async function handleOpenAutomations() {
    setView("automations");
  }

  const handleLoadIntegrations = useCallback(async () => {
    const [webhooksResponse, deliveriesResponse] = await Promise.all([
      api.webhooks(token, organizationId),
      api.webhookDeliveries(token, organizationId),
    ]);
    return {
      webhooks: webhooksResponse.webhooks,
      deliveries: deliveriesResponse.deliveries,
    };
  }, [organizationId, token]);

  async function handleCreateWebhook(data: {
    name: string;
    url: string;
    events: string[];
    enabled?: boolean;
  }) {
    return api.createWebhook(token, organizationId, data);
  }

  async function handleUpdateWebhook(
    webhook: WebhookEndpointRecord,
    data: { enabled: boolean },
  ) {
    await api.updateWebhook(
      token,
      organizationId,
      webhook.id,
      data,
      webhook.version,
    );
  }

  async function handleDeleteWebhook(webhook: WebhookEndpointRecord) {
    await api.deleteWebhook(token, organizationId, webhook.id);
  }

  async function handleTestWebhook(webhookId: string) {
    await api.testWebhook(token, organizationId, webhookId);
  }

  async function handleRetryWebhookDelivery(deliveryId: string) {
    await api.retryWebhookDelivery(token, organizationId, deliveryId);
  }

  async function handleOpenIntegrations() {
    setView("integrations");
  }

  const handleLoadExports = useCallback(async () => {
    const response = await api.exports(token, organizationId);
    return response.exports;
  }, [organizationId, token]);

  async function handleCreateExport(data: {
    type: string;
    format: string;
    filters: Record<string, string>;
  }) {
    await api.createExport(token, organizationId, data);
  }

  async function handleDownloadExport(exportId: string) {
    return api.downloadExport(token, organizationId, exportId);
  }

  async function handleDeleteExport(job: ExportJobRecord) {
    await api.deleteExport(token, organizationId, job.id);
  }

  async function handleOpenReports() {
    setView("reports");
  }

  const handleLoadOrganizationSettings = useCallback(async () => {
    return api.organizationSettings(token, organizationId);
  }, [organizationId, token]);

  async function handleUpdateOrganizationSettings(name: string) {
    const updated = await api.updateOrganizationSettings(
      token,
      organizationId,
      name,
    );
    setOrganizations((current) =>
      current.map((organization) =>
        organization.id === organizationId
          ? { ...organization, name: updated.organization.name }
          : organization,
      ),
    );
    await loadDashboard(token, organizationId);
    return updated;
  }

  async function handleOpenSettings() {
    setView("settings");
  }

  const handleLoadAuditLogs = useCallback(async () => {
    const response = await api.organizationAuditLogs(token, organizationId);
    return response.auditLogs;
  }, [organizationId, token]);

  async function handleOpenAudit() {
    setView("audit");
  }

  async function handleUpdateTask(task: TaskUpdateTarget, status: string) {
    try {
      await api.updateTaskStatus(
        token,
        organizationId,
        task.project.id,
        task.id,
        status,
        task.version,
      );
      await loadDashboard(token, organizationId);
      if (view === "tasks") await loadMyTasks(token, organizationId);
      if (view === "board" || view === "list")
        await loadBoardTasks(token, organizationId, boardProjectId);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        await loadDashboard(token, organizationId);
        if (view === "tasks") await loadMyTasks(token, organizationId);
        if (view === "board" || view === "list")
          await loadBoardTasks(token, organizationId, boardProjectId);
        throw new Error(
          "This task changed elsewhere. The latest version has been loaded; please try again.",
        );
      }
      throw cause;
    }
  }

  async function handleBulkUpdateTasks(
    tasks: { id: string; expectedVersion: number }[],
    status: string,
  ) {
    try {
      await api.bulkUpdateTaskStatus(
        token,
        organizationId,
        boardProjectId,
        tasks,
        status,
      );
      await loadDashboard(token, organizationId);
      await loadBoardTasks(token, organizationId, boardProjectId);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        await loadDashboard(token, organizationId);
        await loadBoardTasks(token, organizationId, boardProjectId);
        throw new Error(
          "One or more selected tasks changed elsewhere. The latest versions have been loaded; review and try again.",
        );
      }
      throw cause;
    }
  }

  async function handleUpdateTaskDueDate(
    task: DueDateUpdateTarget,
    dueDate: string | null,
  ) {
    try {
      await api.updateTaskDueDate(
        token,
        organizationId,
        task.project.id,
        task.id,
        dueDate,
        task.version,
      );
      await loadCalendarTasks(token, organizationId);
      await loadDashboard(token, organizationId);
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 409) {
        await loadCalendarTasks(token, organizationId);
        throw new Error(
          "This task changed elsewhere. The calendar has been refreshed; please try again.",
        );
      }
      throw cause;
    }
  }

  if (screen === "checking")
    return (
      <main className="screen-loader">
        <span className="loader-mark">W</span>
        <p>Checking your secure workspace session…</p>
      </main>
    );
  if (screen === "invite" && inviteToken)
    return (
      <InviteScreen
        onAcceptAuthenticated={handleAcceptInvitationAuthenticated}
        onAcceptNewUser={handleAcceptInvitationNewUser}
        onBackToLogin={handleBackFromInvite}
        token={inviteToken}
        user={user}
      />
    );
  if (screen === "login" || !user) return <LoginScreen onLogin={handleLogin} />;
  if (error && !dashboard)
    return (
      <main className="screen-loader">
        <div className="empty-state">
          <strong>Couldn&apos;t load WorkSphere</strong>
          <p>{error}</p>
          <button
            className="button button-primary"
            onClick={() => void handleLogout()}
            type="button"
          >
            Return to sign in
          </button>
        </div>
      </main>
    );
  if (!dashboard)
    return (
      <main className="screen-loader">
        <div className="empty-state">
          <strong>No organization yet</strong>
          <p>
            Your account does not have an active organization. Ask an owner to
            invite you.
          </p>
          {user.platformRole === "PLATFORM_ADMIN" && (
            <button
              className="button button-primary"
              onClick={() => router.push("/platform")}
              type="button"
            >
              Open platform console
            </button>
          )}
          <button
            className="button button-secondary"
            onClick={() => void handleLogout()}
            type="button"
          >
            Sign out
          </button>
        </div>
      </main>
    );

  return (
    <>
      {error && (
        <div className="global-toast" role="alert">
          <span>{error}</span>
          <button
            aria-label="Dismiss"
            onClick={() => setError("")}
            type="button"
          >
            ×
          </button>
        </div>
      )}
      <Dashboard
        dashboard={dashboard}
        view={view}
        realtimeVersion={realtimeVersion}
        projects={projects}
        boardTasks={boardTasks}
        boardProjectId={boardProjectId}
        calendarTasks={calendarTasks}
        calendarLoading={calendarLoading}
        assignedTasks={myTasksData.tasks}
        taskSummary={myTasksData.summary}
        loading={loading}
        projectsLoading={projectsLoading}
        tasksLoading={tasksLoading}
        boardLoading={boardLoading || projectsLoading}
        canCreateProject={canCreateProject}
        onOpenProjects={handleOpenProjects}
        onOpenTasks={handleOpenTasks}
        onOpenBoard={handleOpenBoard}
        onOpenTaskList={handleOpenTaskList}
        onOpenCalendar={handleOpenCalendar}
        onOpenMilestones={handleOpenMilestones}
        onOpenMembers={handleOpenMembers}
        onOpenTeams={handleOpenTeams}
        onOpenAnalytics={handleOpenAnalytics}
        onOpenNotifications={handleOpenNotifications}
        onOpenAutomations={handleOpenAutomations}
        onOpenIntegrations={handleOpenIntegrations}
        onOpenReports={handleOpenReports}
        onOpenSettings={handleOpenSettings}
        onOpenAudit={handleOpenAudit}
        onSelectBoardProject={handleSelectBoardProject}
        onBulkUpdateTasks={handleBulkUpdateTasks}
        onUpdateTaskDueDate={handleUpdateTaskDueDate}
        onGoOverview={() => setView("overview")}
        onCreateTask={handleCreateTask}
        onLoadProjectMembers={handleLoadProjectMembers}
        onLoadTaskDetails={handleLoadTaskDetails}
        onUpdateTaskDetails={handleUpdateTaskDetails}
        onCreateSubtask={handleCreateSubtask}
        onUpdateSubtaskStatus={handleUpdateSubtaskStatus}
        onLoadTaskComments={handleLoadTaskComments}
        onCreateTaskComment={handleCreateTaskComment}
        onUpdateTaskComment={handleUpdateTaskComment}
        onDeleteTaskComment={handleDeleteTaskComment}
        onSetTaskCommentReaction={handleSetTaskCommentReaction}
        onRemoveTaskCommentReaction={handleRemoveTaskCommentReaction}
        onLoadTaskAttachments={handleLoadTaskAttachments}
        onUploadTaskAttachment={handleUploadTaskAttachment}
        onDownloadTaskAttachment={handleDownloadTaskAttachment}
        onDeleteTaskAttachment={handleDeleteTaskAttachment}
        onLoadMilestones={handleLoadMilestones}
        onCreateMilestone={handleCreateMilestone}
        onUpdateMilestone={handleUpdateMilestone}
        onDeleteMilestone={handleDeleteMilestone}
        onUpdateProject={handleUpdateProject}
        onLoadProjectMemberships={handleLoadProjectMemberships}
        onAddProjectMember={handleAddProjectMember}
        onUpdateProjectMember={handleUpdateProjectMember}
        onRemoveProjectMember={handleRemoveProjectMember}
        onLoadOrganizationDirectory={handleLoadOrganizationDirectory}
        onUpdateOrganizationMember={handleUpdateOrganizationMember}
        onCreateOrganizationInvitation={handleCreateOrganizationInvitation}
        onResendOrganizationInvitation={handleResendOrganizationInvitation}
        onRevokeOrganizationInvitation={handleRevokeOrganizationInvitation}
        onLoadTeams={handleLoadTeams}
        onCreateTeam={handleCreateTeam}
        onUpdateTeam={handleUpdateTeam}
        onDeleteTeam={handleDeleteTeam}
        onAddTeamMember={handleAddTeamMember}
        onRemoveTeamMember={handleRemoveTeamMember}
        onLoadAnalytics={handleLoadAnalytics}
        onLoadNotifications={handleLoadNotifications}
        onLoadUnreadNotificationCount={handleLoadUnreadNotificationCount}
        onMarkNotificationRead={handleMarkNotificationRead}
        onMarkAllNotificationsRead={handleMarkAllNotificationsRead}
        onLoadWorkflows={handleLoadWorkflows}
        onCreateWorkflow={handleCreateWorkflow}
        onUpdateWorkflow={handleUpdateWorkflow}
        onDeleteWorkflow={handleDeleteWorkflow}
        onRetryWorkflowExecution={handleRetryWorkflowExecution}
        onLoadIntegrations={handleLoadIntegrations}
        onCreateWebhook={handleCreateWebhook}
        onUpdateWebhook={handleUpdateWebhook}
        onDeleteWebhook={handleDeleteWebhook}
        onTestWebhook={handleTestWebhook}
        onRetryWebhookDelivery={handleRetryWebhookDelivery}
        onLoadExports={handleLoadExports}
        onCreateExport={handleCreateExport}
        onDownloadExport={handleDownloadExport}
        onDeleteExport={handleDeleteExport}
        onLoadOrganizationSettings={handleLoadOrganizationSettings}
        onUpdateOrganizationSettings={handleUpdateOrganizationSettings}
        onLoadAuditLogs={handleLoadAuditLogs}
        onCreateProject={handleCreateProject}
        onLogout={() => void handleLogout()}
        onUpdateProfile={handleUpdateProfile}
        onSelectOrganization={(id) => void handleOrganizationSelect(id)}
        onUpdateTask={handleUpdateTask}
        organizationId={organizationId}
        organizations={organizations}
        user={user}
      />
    </>
  );
}
