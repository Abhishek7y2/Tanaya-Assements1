/**
 * Two-instance realtime verification.
 *
 * Sposes two real API server processes (built dist) sharing one Redis.
 * A subscriber connected to instance B must receive an event published
 * through instance A, proving Redis pub/sub distribution and Redis-backed
 * single-use tickets across processes.
 *
 * Prerequisites:
 *   - `npm run build --workspace @worksphere/api` has been run.
 *   - Redis reachable (default redis://localhost:6380, override REDIS_URL).
 *   - WORKSPHERE_DEMO_EMAIL / WORKSPHERE_DEMO_PASSWORD for a seeded user.
 *
 * Usage:
 *   $env:WORKSPHERE_DEMO_PASSWORD = "..."; node scripts/verify-realtime-two-instances.mjs
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const entry = join(root, "services/api/dist/server.js");
if (!existsSync(entry)) {
  console.error("dist/server.js not found — run the API build first.");
  process.exit(2);
}

function readDotEnv(path) {
  const values = {};
  try {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const match = line.match(/^([^#=]+)=(.*)$/);
      if (match) values[match[1].trim()] = match[2].trim();
    }
  } catch {
    // fall through to defaults below
  }
  return values;
}

const envFile = readDotEnv(join(root, "services/api/.env"));
const databaseUrl = process.env.DATABASE_URL ?? envFile.DATABASE_URL;
const tokenSecret =
  process.env.AUTH_ACCESS_TOKEN_SECRET ?? envFile.AUTH_ACCESS_TOKEN_SECRET;
const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6380";
const email = process.env.WORKSPHERE_DEMO_EMAIL ?? "owner@tanaya.example";
const password = process.env.WORKSPHERE_DEMO_PASSWORD;
if (!databaseUrl || !tokenSecret) {
  console.error("DATABASE_URL and AUTH_ACCESS_TOKEN_SECRET are required.");
  process.exit(2);
}
if (!password) {
  console.error("Set WORKSPHERE_DEMO_PASSWORD for the seeded demo user.");
  process.exit(2);
}

const children = [];
function startInstance(port) {
  const child = spawn(process.execPath, [entry], {
    cwd: root,
    env: {
      ...process.env,
      API_PORT: String(port),
      DATABASE_URL: databaseUrl,
      AUTH_ACCESS_TOKEN_SECRET: tokenSecret,
      REDIS_URL: redisUrl,
      WEB_ORIGIN: "http://localhost:3001",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) =>
    process.stdout.write(`[api:${port}] ${chunk}`),
  );
  child.stderr.on("data", (chunk) =>
    process.stderr.write(`[api:${port}] ${chunk}`),
  );
  children.push(child);
  return child;
}

async function waitForHealth(port, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(
        `http://127.0.0.1:${port}/api/v1/health/live`,
      );
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`instance on port ${port} did not become healthy`);
}

async function apiJson(port, method, path, token, body) {
  const response = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      origin: "http://localhost:3001",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // leave null
  }
  return { status: response.status, json, text };
}

async function login(port) {
  const result = await apiJson(port, "POST", "/auth/login", null, {
    email,
    password,
  });
  if (result.status !== 200) {
    throw new Error(
      `login failed on port ${port}: ${result.status} ${result.text}`,
    );
  }
  return result.json.data.accessToken;
}

async function main() {
  const portA = 4101;
  const portB = 4102;
  startInstance(portA);
  startInstance(portB);
  await waitForHealth(portA);
  await waitForHealth(portB);
  console.log("both instances healthy");

  const tokenA = await login(portA);
  const tokenB = await login(portB);
  const orgs = await apiJson(portA, "GET", "/auth/organizations", tokenA);
  const organizationId = orgs.json.data.organizations[0].id;
  const projects = await apiJson(
    portA,
    "GET",
    `/organizations/${organizationId}/projects`,
    tokenA,
  );
  const project = projects.json.data.projects[0];
  const tasks = await apiJson(
    portA,
    "GET",
    `/organizations/${organizationId}/projects/${project.id}/tasks`,
    tokenA,
  );
  const taskList = tasks.json.data.tasks ?? tasks.json.data;
  const task = Array.isArray(taskList) ? taskList[0] : null;
  if (!task) throw new Error("demo project has no task to update");

  // Subscriber connects to instance B with a ticket minted by instance B.
  const ticketResult = await apiJson(
    portB,
    "POST",
    `/organizations/${organizationId}/realtime-tickets`,
    tokenB,
    {},
  );
  if (ticketResult.status !== 201) {
    throw new Error(`ticket mint failed: ${ticketResult.status}`);
  }
  const ticket = ticketResult.json.data.ticket;
  const controller = new AbortController();
  const streamResponse = await fetch(
    `http://127.0.0.1:${portB}/api/v1/organizations/${organizationId}/events?ticket=${encodeURIComponent(ticket)}`,
    { headers: { origin: "http://localhost:3001" }, signal: controller.signal },
  );
  if (!streamResponse.ok) {
    throw new Error(`SSE connect failed: ${streamResponse.status}`);
  }
  const reader = streamResponse.body.getReader();
  const decoder = new TextDecoder();
  let received = "";
  const readLoop = (async () => {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      received += decoder.decode(value, { stream: true });
      if (received.includes("TASK_STATUS_CHANGED")) return;
    }
  })();

  await new Promise((resolve) => setTimeout(resolve, 700));

  // Publish through instance A: flip the task status.
  const nextStatus = task.status === "DONE" ? "TODO" : "DONE";
  const update = await apiJson(
    portA,
    "PATCH",
    `/organizations/${organizationId}/projects/${project.id}/tasks/${task.id}/status`,
    tokenA,
    { status: nextStatus, expectedVersion: task.version },
  );
  if (update.status !== 200) {
    throw new Error(
      `task update via A failed: ${update.status} ${update.text}`,
    );
  }
  console.log(`instance A updated task to ${nextStatus} (HTTP 200)`);

  await Promise.race([
    readLoop,
    new Promise((_, reject) =>
      setTimeout(
        () => reject(new Error("timeout waiting for cross-instance event")),
        15_000,
      ),
    ),
  ]);
  controller.abort();
  if (!received.includes("TASK_STATUS_CHANGED")) {
    throw new Error(`event not received on instance B. Received: ${received}`);
  }
  console.log(
    "PASS: instance B received TASK_STATUS_CHANGED published via instance A",
  );
}

main()
  .then(() => {
    console.log("two-instance realtime verification: PASS");
  })
  .catch((error) => {
    console.error(
      `two-instance realtime verification: FAIL — ${error.message}`,
    );
    process.exitCode = 1;
  })
  .finally(() => {
    for (const child of children) {
      child.kill("SIGTERM");
    }
    setTimeout(() => {
      for (const child of children) child.kill("SIGKILL");
      process.exit(process.exitCode ?? 0);
    }, 500);
  });
