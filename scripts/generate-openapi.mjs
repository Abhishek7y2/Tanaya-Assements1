import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// [method, expressPath, summary, tag]
const routes = [
  ["GET", "/health/live", "API liveness", "Health"],
  ["GET", "/health/ready", "API readiness", "Health"],
  ["POST", "/auth/login", "Sign in", "Auth"],
  ["POST", "/auth/refresh", "Rotate refresh token", "Auth"],
  ["POST", "/auth/logout", "Revoke session", "Auth"],
  ["GET", "/auth/me", "Current user", "Auth"],
  ["GET", "/auth/organizations", "List current user organizations", "Auth"],
  [
    "GET",
    "/auth/invitations/validate",
    "Validate invitation token",
    "Invitations",
  ],
  [
    "POST",
    "/auth/invitations/accept-authenticated",
    "Accept invitation as signed-in user",
    "Invitations",
  ],
  [
    "POST",
    "/auth/invitations/accept",
    "Accept invitation and create account",
    "Invitations",
  ],
  [
    "GET",
    "/organizations/:organizationId/dashboard",
    "Organization dashboard",
    "Dashboard",
  ],
  [
    "GET",
    "/organizations/:organizationId/analytics",
    "Organization analytics via FastAPI",
    "Analytics",
  ],
  [
    "GET",
    "/organizations/:organizationId/projects",
    "List projects",
    "Projects",
  ],
  [
    "POST",
    "/organizations/:organizationId/projects",
    "Create project",
    "Projects",
  ],
  [
    "PATCH",
    "/organizations/:organizationId/projects/:projectId",
    "Update project",
    "Projects",
  ],
  [
    "GET",
    "/organizations/:organizationId/projects/:projectId/memberships",
    "List project memberships",
    "Projects",
  ],
  [
    "POST",
    "/organizations/:organizationId/projects/:projectId/members",
    "Add project member",
    "Projects",
  ],
  [
    "PATCH",
    "/organizations/:organizationId/projects/:projectId/members/:userId",
    "Change project member role",
    "Projects",
  ],
  [
    "DELETE",
    "/organizations/:organizationId/projects/:projectId/members/:userId",
    "Remove project member",
    "Projects",
  ],
  [
    "GET",
    "/organizations/:organizationId/projects/:projectId/members",
    "List assignable project members",
    "Projects",
  ],
  [
    "GET",
    "/organizations/:organizationId/projects/:projectId/milestones",
    "List milestones",
    "Milestones",
  ],
  [
    "POST",
    "/organizations/:organizationId/projects/:projectId/milestones",
    "Create milestone",
    "Milestones",
  ],
  [
    "PATCH",
    "/organizations/:organizationId/projects/:projectId/milestones/:milestoneId",
    "Update milestone",
    "Milestones",
  ],
  [
    "DELETE",
    "/organizations/:organizationId/projects/:projectId/milestones/:milestoneId",
    "Delete milestone",
    "Milestones",
  ],
  [
    "GET",
    "/organizations/:organizationId/tasks",
    "List my assigned tasks",
    "Tasks",
  ],
  [
    "GET",
    "/organizations/:organizationId/projects/:projectId/tasks",
    "List project tasks",
    "Tasks",
  ],
  [
    "POST",
    "/organizations/:organizationId/projects/:projectId/tasks",
    "Create task",
    "Tasks",
  ],
  [
    "GET",
    "/organizations/:organizationId/projects/:projectId/tasks/:taskId",
    "Task details",
    "Tasks",
  ],
  [
    "PATCH",
    "/organizations/:organizationId/projects/:projectId/tasks/:taskId",
    "Edit task",
    "Tasks",
  ],
  [
    "PATCH",
    "/organizations/:organizationId/projects/:projectId/tasks/:taskId/status",
    "Update task status",
    "Tasks",
  ],
  [
    "PATCH",
    "/organizations/:organizationId/projects/:projectId/tasks/:taskId/due-date",
    "Update task due date",
    "Tasks",
  ],
  [
    "PATCH",
    "/organizations/:organizationId/projects/:projectId/tasks/bulk-status",
    "Bulk update task status",
    "Tasks",
  ],
  [
    "POST",
    "/organizations/:organizationId/projects/:projectId/tasks/:taskId/subtasks",
    "Create subtask",
    "Tasks",
  ],
  [
    "PATCH",
    "/organizations/:organizationId/projects/:projectId/tasks/:taskId/subtasks/:subtaskId/status",
    "Update subtask completion",
    "Tasks",
  ],
  [
    "GET",
    "/organizations/:organizationId/projects/:projectId/tasks/:taskId/comments",
    "List task comments",
    "Comments",
  ],
  [
    "POST",
    "/organizations/:organizationId/projects/:projectId/tasks/:taskId/comments",
    "Create task comment",
    "Comments",
  ],
  [
    "PATCH",
    "/organizations/:organizationId/projects/:projectId/tasks/:taskId/comments/:commentId",
    "Edit task comment",
    "Comments",
  ],
  [
    "DELETE",
    "/organizations/:organizationId/projects/:projectId/tasks/:taskId/comments/:commentId",
    "Delete task comment",
    "Comments",
  ],
  [
    "PUT",
    "/organizations/:organizationId/projects/:projectId/tasks/:taskId/comments/:commentId/reactions",
    "Add comment reaction",
    "Comments",
  ],
  [
    "DELETE",
    "/organizations/:organizationId/projects/:projectId/tasks/:taskId/comments/:commentId/reactions",
    "Remove comment reaction",
    "Comments",
  ],
  [
    "GET",
    "/organizations/:organizationId/projects/:projectId/tasks/:taskId/attachments",
    "List task attachments",
    "Attachments",
  ],
  [
    "POST",
    "/organizations/:organizationId/projects/:projectId/tasks/:taskId/attachments",
    "Upload task attachment",
    "Attachments",
  ],
  [
    "GET",
    "/organizations/:organizationId/projects/:projectId/tasks/:taskId/attachments/:attachmentId/download",
    "Download task attachment",
    "Attachments",
  ],
  [
    "DELETE",
    "/organizations/:organizationId/projects/:projectId/tasks/:taskId/attachments/:attachmentId",
    "Delete task attachment",
    "Attachments",
  ],
  [
    "GET",
    "/organizations/:organizationId/members",
    "List organization members",
    "Members",
  ],
  [
    "PATCH",
    "/organizations/:organizationId/members/:userId",
    "Update organization member",
    "Members",
  ],
  [
    "GET",
    "/organizations/:organizationId/invitations",
    "List invitations",
    "Invitations",
  ],
  [
    "POST",
    "/organizations/:organizationId/invitations",
    "Create invitation",
    "Invitations",
  ],
  [
    "POST",
    "/organizations/:organizationId/invitations/:invitationId/resend",
    "Resend invitation",
    "Invitations",
  ],
  [
    "DELETE",
    "/organizations/:organizationId/invitations/:invitationId",
    "Revoke invitation",
    "Invitations",
  ],
  ["GET", "/organizations/:organizationId/teams", "List teams", "Teams"],
  [
    "GET",
    "/organizations/:organizationId/teams/:teamId",
    "Team details",
    "Teams",
  ],
  ["POST", "/organizations/:organizationId/teams", "Create team", "Teams"],
  [
    "PATCH",
    "/organizations/:organizationId/teams/:teamId",
    "Update team",
    "Teams",
  ],
  [
    "DELETE",
    "/organizations/:organizationId/teams/:teamId",
    "Delete team",
    "Teams",
  ],
  [
    "POST",
    "/organizations/:organizationId/teams/:teamId/members",
    "Add team member",
    "Teams",
  ],
  [
    "DELETE",
    "/organizations/:organizationId/teams/:teamId/members/:userId",
    "Remove team member",
    "Teams",
  ],
  [
    "GET",
    "/organizations/:organizationId/notifications",
    "List notifications",
    "Notifications",
  ],
  [
    "GET",
    "/organizations/:organizationId/notifications/unread-count",
    "Unread notification count",
    "Notifications",
  ],
  [
    "POST",
    "/organizations/:organizationId/notifications/read-all",
    "Mark all notifications read",
    "Notifications",
  ],
  [
    "PATCH",
    "/organizations/:organizationId/notifications/:notificationId/read",
    "Mark notification read",
    "Notifications",
  ],
  [
    "GET",
    "/organizations/:organizationId/workflows",
    "List workflow rules",
    "Workflows",
  ],
  [
    "POST",
    "/organizations/:organizationId/workflows",
    "Create workflow rule",
    "Workflows",
  ],
  [
    "PATCH",
    "/organizations/:organizationId/workflows/:workflowId",
    "Update workflow rule",
    "Workflows",
  ],
  [
    "DELETE",
    "/organizations/:organizationId/workflows/:workflowId",
    "Delete workflow rule",
    "Workflows",
  ],
  [
    "GET",
    "/organizations/:organizationId/workflow-executions",
    "List workflow executions",
    "Workflows",
  ],
  [
    "GET",
    "/organizations/:organizationId/workflow-executions/:executionId",
    "Workflow execution details",
    "Workflows",
  ],
  [
    "POST",
    "/organizations/:organizationId/workflow-executions/:executionId/retry",
    "Retry workflow execution",
    "Workflows",
  ],
  [
    "POST",
    "/organizations/:organizationId/realtime-tickets",
    "Mint realtime ticket",
    "Realtime",
  ],
  [
    "GET",
    "/organizations/:organizationId/events",
    "Realtime SSE stream",
    "Realtime",
  ],
  [
    "GET",
    "/organizations/:organizationId/webhooks",
    "List webhooks",
    "Webhooks",
  ],
  [
    "POST",
    "/organizations/:organizationId/webhooks",
    "Create webhook",
    "Webhooks",
  ],
  [
    "PATCH",
    "/organizations/:organizationId/webhooks/:webhookId",
    "Update webhook",
    "Webhooks",
  ],
  [
    "DELETE",
    "/organizations/:organizationId/webhooks/:webhookId",
    "Delete webhook",
    "Webhooks",
  ],
  [
    "POST",
    "/organizations/:organizationId/webhooks/:webhookId/test",
    "Send test webhook",
    "Webhooks",
  ],
  [
    "GET",
    "/organizations/:organizationId/webhook-deliveries",
    "List webhook deliveries",
    "Webhooks",
  ],
  [
    "POST",
    "/organizations/:organizationId/webhook-deliveries/:deliveryId/retry",
    "Retry webhook delivery",
    "Webhooks",
  ],
  [
    "POST",
    "/organizations/:organizationId/exports",
    "Create export job",
    "Exports",
  ],
  [
    "GET",
    "/organizations/:organizationId/exports",
    "List export jobs",
    "Exports",
  ],
  [
    "GET",
    "/organizations/:organizationId/exports/:exportId",
    "Export job details",
    "Exports",
  ],
  [
    "GET",
    "/organizations/:organizationId/exports/:exportId/download",
    "Download export",
    "Exports",
  ],
  [
    "DELETE",
    "/organizations/:organizationId/exports/:exportId",
    "Delete export job",
    "Exports",
  ],
  [
    "GET",
    "/organizations/:organizationId/settings",
    "Organization settings",
    "Settings",
  ],
  [
    "PATCH",
    "/organizations/:organizationId/settings",
    "Update organization settings",
    "Settings",
  ],
  [
    "GET",
    "/organizations/:organizationId/audit-logs",
    "List organization audit logs",
    "Audit",
  ],
  ["GET", "/platform/overview", "Platform overview metrics", "Platform"],
  [
    "GET",
    "/platform/organizations",
    "List organizations (platform admin)",
    "Platform",
  ],
  [
    "GET",
    "/platform/organizations/:organizationId",
    "Organization details (platform admin)",
    "Platform",
  ],
  [
    "PATCH",
    "/platform/organizations/:organizationId/status",
    "Update organization status (platform admin)",
    "Platform",
  ],
];

function openApiPath(path) {
  return path.replace(/:([A-Za-z]+)/g, "{$1}");
}

function parametersFor(path) {
  return [...path.matchAll(/:([A-Za-z]+)/g)].map((match) => ({
    name: match[1],
    in: "path",
    required: true,
    schema: { type: "string" },
  }));
}

function operationId(method, path, index) {
  const cleaned = path
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map((part, partIndex) =>
      partIndex === 0
        ? part.toLowerCase()
        : part[0].toUpperCase() + part.slice(1).toLowerCase(),
    )
    .join("");
  return `${method.toLowerCase()}${cleaned || index}`;
}

const platformOperationOverrides = {
  "GET /platform/overview": {
    description: "Requires authenticated user with PLATFORM_ADMIN role.",
    responses: {
      200: {
        description: "Platform overview metrics",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                data: {
                  type: "object",
                  properties: {
                    organizations: {
                      type: "object",
                      properties: {
                        total: { type: "integer" },
                        active: { type: "integer" },
                        suspended: { type: "integer" },
                      },
                    },
                    users: {
                      type: "object",
                      properties: { total: { type: "integer" } },
                    },
                    projects: {
                      type: "object",
                      properties: { total: { type: "integer" } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      401: { $ref: "#/components/responses/Unauthorized" },
      403: { $ref: "#/components/responses/Forbidden" },
    },
  },
  "GET /platform/organizations": {
    description: "Requires authenticated user with PLATFORM_ADMIN role.",
    extraParameters: [
      {
        name: "limit",
        in: "query",
        required: false,
        schema: { type: "integer", minimum: 1, maximum: 200, default: 50 },
      },
      {
        name: "offset",
        in: "query",
        required: false,
        schema: { type: "integer", minimum: 0, default: 0 },
      },
      {
        name: "status",
        in: "query",
        required: false,
        schema: { type: "string", enum: ["ACTIVE", "SUSPENDED"] },
      },
    ],
    responses: {
      200: {
        description: "List organizations (platform admin)",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                data: {
                  type: "object",
                  properties: {
                    organizations: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          id: { type: "string" },
                          name: { type: "string" },
                          slug: { type: "string" },
                          status: {
                            type: "string",
                            enum: ["ACTIVE", "SUSPENDED"],
                          },
                          createdAt: { type: "string" },
                          updatedAt: { type: "string" },
                          counts: {
                            type: "object",
                            properties: {
                              members: { type: "integer" },
                              projects: { type: "integer" },
                              teams: { type: "integer" },
                            },
                          },
                          owner: {
                            type: ["object", "null"],
                            properties: {
                              id: { type: "string" },
                              name: { type: "string" },
                              email: { type: "string" },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      400: { $ref: "#/components/responses/BadRequest" },
      401: { $ref: "#/components/responses/Unauthorized" },
      403: { $ref: "#/components/responses/Forbidden" },
    },
  },
  "GET /platform/organizations/:organizationId": {
    description: "Requires authenticated user with PLATFORM_ADMIN role.",
    responses: {
      200: {
        description: "Organization details (platform admin)",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                data: {
                  type: "object",
                  properties: {
                    organization: {
                      type: "object",
                      properties: {
                        id: { type: "string" },
                        name: { type: "string" },
                        slug: { type: "string" },
                        status: {
                          type: "string",
                          enum: ["ACTIVE", "SUSPENDED"],
                        },
                        createdAt: { type: "string" },
                        updatedAt: { type: "string" },
                        counts: {
                          type: "object",
                          properties: {
                            members: { type: "integer" },
                            projects: { type: "integer" },
                            teams: { type: "integer" },
                            tasks: { type: "integer" },
                          },
                        },
                        owner: {
                          type: ["object", "null"],
                          properties: {
                            id: { type: "string" },
                            name: { type: "string" },
                            email: { type: "string" },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      401: { $ref: "#/components/responses/Unauthorized" },
      403: { $ref: "#/components/responses/Forbidden" },
      404: { $ref: "#/components/responses/NotFound" },
    },
  },
  "PATCH /platform/organizations/:organizationId/status": {
    description: "Requires authenticated user with PLATFORM_ADMIN role.",
    requestBody: {
      required: true,
      content: {
        "application/json": {
          schema: {
            type: "object",
            required: ["status"],
            additionalProperties: false,
            properties: {
              status: { type: "string", enum: ["ACTIVE", "SUSPENDED"] },
            },
          },
        },
      },
    },
    responses: {
      200: {
        description: "Update organization status (platform admin)",
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                data: {
                  type: "object",
                  properties: {
                    organization: {
                      type: "object",
                      properties: {
                        id: { type: "string" },
                        name: { type: "string" },
                        slug: { type: "string" },
                        status: {
                          type: "string",
                          enum: ["ACTIVE", "SUSPENDED"],
                        },
                        updatedAt: { type: "string" },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      400: { $ref: "#/components/responses/BadRequest" },
      401: { $ref: "#/components/responses/Unauthorized" },
      403: { $ref: "#/components/responses/Forbidden" },
      404: { $ref: "#/components/responses/NotFound" },
    },
  },
};

const paths = {};
for (const [index, [method, expressPath, summary, tag]] of routes.entries()) {
  const path = openApiPath(expressPath);
  paths[path] ??= {};
  const successStatus = method === "POST" ? "201" : "200";
  const override = platformOperationOverrides[`${method} ${expressPath}`];
  const operation = {
    operationId: operationId(method, expressPath, index),
    summary,
    ...(override?.description ? { description: override.description } : {}),
    tags: [tag],
    ...(override ? { security: [{ bearerAuth: [] }] } : {}),
    parameters: [
      ...parametersFor(expressPath),
      ...(override?.extraParameters ?? []),
    ],
    ...(override?.requestBody ? { requestBody: override.requestBody } : {}),
    responses: override?.responses ?? {
      [successStatus]: {
        description: summary,
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ApiEnvelope" },
          },
        },
      },
      400: { $ref: "#/components/responses/BadRequest" },
      401: { $ref: "#/components/responses/Unauthorized" },
      403: { $ref: "#/components/responses/Forbidden" },
      404: { $ref: "#/components/responses/NotFound" },
      409: { $ref: "#/components/responses/Conflict" },
    },
  };
  paths[path][method.toLowerCase()] = operation;
}

const openapi = {
  openapi: "3.1.0",
  info: {
    title: "WorkSphere Business API",
    version: "0.1.0",
    description:
      "Versioned Express business API. Authorization and tenant scope are enforced server-side. Regenerate with: node scripts/generate-openapi.mjs",
  },
  servers: [{ url: "http://localhost:4000/api/v1" }],
  security: [{ bearerAuth: [] }],
  paths,
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT-like opaque access token",
      },
    },
    schemas: {
      ApiEnvelope: {
        type: "object",
        properties: {
          data: {
            type: ["object", "array", "string", "number", "boolean", "null"],
          },
          error: { $ref: "#/components/schemas/ApiError" },
        },
      },
      ApiError: {
        type: "object",
        properties: {
          code: { type: "string" },
          message: { type: "string" },
          requestId: { type: "string" },
          currentVersion: { type: "integer" },
        },
      },
    },
    responses: {
      BadRequest: {
        description: "Invalid request",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ApiEnvelope" },
          },
        },
      },
      Unauthorized: {
        description: "Authentication required or invalid",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ApiEnvelope" },
          },
        },
      },
      Forbidden: {
        description: "Authenticated user cannot perform this action",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ApiEnvelope" },
          },
        },
      },
      NotFound: {
        description: "Resource not found in scope",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ApiEnvelope" },
          },
        },
      },
      Conflict: {
        description: "Version or state conflict",
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ApiEnvelope" },
          },
        },
      },
    },
  },
};

function yamlString(value) {
  return JSON.stringify(value);
}

function toYaml(value, indent = 0) {
  const pad = " ".repeat(indent);
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    return value
      .map((item) => {
        if (item && typeof item === "object") {
          const nested = toYaml(item, indent + 2);
          const lines = nested.split("\n");
          return `${pad}- ${lines[0].trim()}\n${lines.slice(1).join("\n")}`;
        }
        return `${pad}- ${yamlString(String(item))}`;
      })
      .join("\n");
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    if (!entries.length) return "{}";
    return entries
      .map(([key, entry]) => {
        if (entry && typeof entry === "object" && Object.keys(entry).length) {
          return `${pad}${key}:\n${toYaml(entry, indent + 2)}`;
        }
        return `${pad}${key}: ${yamlString(String(entry))}`;
      })
      .join("\n");
  }
  return `${pad}${yamlString(String(value))}`;
}

// The generic YAML emitter above is only used for scalar leaves via
// JSON.stringify below; build the document with a small purpose-built
// emitter instead to keep nested structures readable.
function emit(value, indent = 0) {
  const pad = " ".repeat(indent);
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (item && typeof item === "object") {
          const nested = emit(item, indent + 2).split("\n");
          return `${pad}- ${nested[0].trim()}\n${nested.slice(1).join("\n")}`;
        }
        return `${pad}- ${JSON.stringify(item)}`;
      })
      .join("\n");
  }
  if (value && typeof value === "object") {
    return Object.entries(value)
      .map(([key, entry]) => {
        if (entry && typeof entry === "object" && Object.keys(entry).length) {
          return `${pad}${key}:\n${emit(entry, indent + 2)}`;
        }
        if (entry && typeof entry === "object") return `${pad}${key}: {}`;
        if (typeof entry === "number" || typeof entry === "boolean")
          return `${pad}${key}: ${entry}`;
        return `${pad}${key}: ${JSON.stringify(entry)}`;
      })
      .join("\n");
  }
  return `${pad}${JSON.stringify(value)}`;
}

const grouped = new Map();
for (const [method, expressPath, summary, tag] of routes) {
  if (!grouped.has(tag)) grouped.set(tag, []);
  const pathSegments = expressPath.split("/").filter(Boolean);
  grouped.get(tag).push({
    name: summary,
    request: {
      method: method.toUpperCase(),
      header: [{ key: "Authorization", value: "Bearer {{accessToken}}" }],
      url: {
        raw: `{{baseUrl}}${expressPath}`,
        host: ["{{baseUrl}}"],
        path: pathSegments,
      },
    },
    response: [],
  });
}

const postman = {
  info: {
    _postman_id: "7b5f0c5e-worksphere-local",
    name: "WorkSphere Business API",
    schema:
      "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
  },
  variable: [
    { key: "baseUrl", value: "http://localhost:4000/api/v1" },
    { key: "accessToken", value: "" },
  ],
  item: [...grouped.entries()].map(([tag, items]) => ({
    name: tag,
    item: items,
  })),
};

const docsDir = join(root, "docs");
await mkdir(join(docsDir, "postman"), { recursive: true });
await writeFile(join(docsDir, "openapi.yaml"), `${emit(openapi)}\n`, "utf8");
await writeFile(
  join(docsDir, "postman", "worksphere.postman_collection.json"),
  `${JSON.stringify(postman, null, 2)}\n`,
  "utf8",
);
console.log(
  `Generated OpenAPI (${routes.length} operations) and Postman collection.`,
);
