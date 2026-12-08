/**
 * S3-compatible storage verification against the running API.
 *
 * Prerequisites:
 *   - API/workers running with ATTACHMENT_STORAGE_DRIVER=s3 pointing at an
 *     S3-compatible endpoint (MinIO via `--profile s3`, or S3Mock via
 *     `--profile s3mock` with ATTACHMENT_S3_ENDPOINT=http://s3mock:9090).
 *   - WORKSPHERE_DEMO_PASSWORD for the seeded demo user.
 *     Optional: WORKSPHERE_ADMIN_EMAIL / WORKSPHERE_ADMIN_PASSWORD for the
 *     cross-tenant check (a platform admin with no org membership).
 *   - Optional restart check: S3_CHECK_EXPORT_ID=<id> only downloads that
 *     export and prints the result (run again after restarting storage).
 *
 * Usage:
 *   $env:WORKSPHERE_DEMO_PASSWORD = "..."
 *   node scripts/verify-s3-storage.mjs
 */
const base = "http://localhost:4000/api/v1";
const email = process.env.WORKSPHERE_DEMO_EMAIL ?? "owner@tanaya.example";
const password = process.env.WORKSPHERE_DEMO_PASSWORD;
if (!password) {
  console.error("Set WORKSPHERE_DEMO_PASSWORD for the seeded demo user.");
  process.exit(2);
}

function fail(message) {
  console.error(`FAIL: ${message}`);
  process.exitCode = 1;
  throw new Error(message);
}

async function call(method, path, token, body) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      origin: "http://localhost:3001",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // binary/text responses stay unparsed
  }
  return { status: response.status, json, text };
}

async function login(loginEmail, loginPassword) {
  const result = await call("POST", "/auth/login", null, {
    email: loginEmail,
    password: loginPassword,
  });
  if (result.status !== 200) {
    fail(`login failed for ${loginEmail}: ${result.status}`);
  }
  return result.json.data.accessToken;
}

const token = await login(email, password);
const orgs = await call("GET", "/auth/organizations", token);
const organizationId = orgs.json.data.organizations[0].id;
const projects = await call(
  "GET",
  `/organizations/${organizationId}/projects`,
  token,
);
const project = projects.json.data.projects[0];
const tasks = await call(
  "GET",
  `/organizations/${organizationId}/projects/${project.id}/tasks`,
  token,
);
const taskList = tasks.json.data.tasks ?? tasks.json.data;
const task = Array.isArray(taskList) ? taskList[0] : null;
if (!task) fail("demo project has no task for attachment upload");

if (process.env.S3_CHECK_EXPORT_ID) {
  const checkId = process.env.S3_CHECK_EXPORT_ID;
  const download = await call(
    "GET",
    `/organizations/${organizationId}/exports/${checkId}/download`,
    token,
  );
  console.log(
    `export ${checkId} download after restart: HTTP ${download.status} ${download.text.slice(0, 80).replace(/\n/g, " | ")}`,
  );
  if (download.status !== 200) fail("export download failed after restart");
  console.log("PASS: persisted S3 object survived storage restart");
  process.exit(0);
}

const probeContent = "s3-probe-content-2026";
const form = new FormData();
form.append(
  "file",
  new Blob([probeContent], { type: "text/plain" }),
  "s3-probe.txt",
);
const uploadResponse = await fetch(
  `${base}/organizations/${organizationId}/projects/${project.id}/tasks/${task.id}/attachments`,
  {
    method: "POST",
    headers: {
      origin: "http://localhost:3001",
      authorization: `Bearer ${token}`,
    },
    body: form,
  },
);
const uploadText = await uploadResponse.text();
if (uploadResponse.status !== 201) {
  fail(`attachment upload failed: ${uploadResponse.status} ${uploadText}`);
}
const attachment =
  JSON.parse(uploadText).data.attachment ?? JSON.parse(uploadText).data;
console.log(`upload OK (attachment ${attachment.id})`);

const download1 = await call(
  "GET",
  `/organizations/${organizationId}/projects/${project.id}/tasks/${task.id}/attachments/${attachment.id}/download`,
  token,
);
if (download1.status !== 200 || download1.text.trim() !== probeContent) {
  fail(`attachment download mismatch: ${download1.status} ${download1.text}`);
}
console.log("download OK (content matches)");

const adminEmail = process.env.WORKSPHERE_ADMIN_EMAIL;
const adminPassword = process.env.WORKSPHERE_ADMIN_PASSWORD;
if (adminEmail && adminPassword) {
  const adminToken = await login(adminEmail, adminPassword);
  const cross = await call(
    "GET",
    `/organizations/${organizationId}/projects/${project.id}/tasks/${task.id}/attachments/${attachment.id}/download`,
    adminToken,
  );
  console.log(
    `cross-tenant download attempt: HTTP ${cross.status} (expect 404)`,
  );
  if (cross.status !== 404)
    fail("cross-tenant download was not denied with 404");
} else {
  console.log("cross-tenant check skipped (admin env not set)");
}

const exportResult = await call(
  "POST",
  `/organizations/${organizationId}/exports`,
  token,
  { type: "TASKS", format: "CSV", filters: {} },
);
if (exportResult.status !== 201 && exportResult.status !== 200) {
  fail(`export create failed: ${exportResult.status} ${exportResult.text}`);
}
const exportId =
  exportResult.json.data.exportJob?.id ?? exportResult.json.data.id;
console.log(`export created (${exportId}); waiting for worker...`);
let completed = false;
for (let attempt = 0; attempt < 40; attempt += 1) {
  const job = await call(
    "GET",
    `/organizations/${organizationId}/exports/${exportId}`,
    token,
  );
  const status = job.json?.data?.exportJob?.status ?? job.json?.data?.status;
  if (status === "COMPLETED") {
    completed = true;
    break;
  }
  if (status === "FAILED") {
    fail(`export job failed: ${JSON.stringify(job.json)}`);
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
}
if (!completed) fail("export job did not complete in time");
const exportDownload = await call(
  "GET",
  `/organizations/${organizationId}/exports/${exportId}/download`,
  token,
);
if (exportDownload.status !== 200 || !exportDownload.text.includes(",")) {
  fail(`export download failed: ${exportDownload.status}`);
}
console.log(`export download OK (worker wrote to S3; export id ${exportId})`);

const deleted = await call(
  "DELETE",
  `/organizations/${organizationId}/projects/${project.id}/tasks/${task.id}/attachments/${attachment.id}`,
  token,
);
if (deleted.status !== 200) {
  fail(`attachment delete failed: ${deleted.status} ${deleted.text}`);
}
const download2 = await call(
  "GET",
  `/organizations/${organizationId}/projects/${project.id}/tasks/${task.id}/attachments/${attachment.id}/download`,
  token,
);
console.log(`download after delete: HTTP ${download2.status} (expect 404)`);
if (download2.status !== 404) fail("deleted attachment still downloadable");

console.log(`S3_CHECK_EXPORT_ID=${exportId}`);
console.log("PASS: S3 upload/download/export/cross-tenant/delete verification");
