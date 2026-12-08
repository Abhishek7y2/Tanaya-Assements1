import "dotenv/config";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.TEST_DATABASE_URL) {
  throw new Error(
    "Set TEST_DATABASE_URL in services/api/.env before running database integration tests.",
  );
}

// Ensure both the test fixture client and the API readiness probe use the isolated test database.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.AUTH_ACCESS_TOKEN_SECRET ??=
  "integration-test-only-secret-at-least-32-bytes";
process.env.ATTACHMENT_STORAGE_DRIVER = "local";
process.env.ATTACHMENT_STORAGE_ROOT = mkdtempSync(
  join(tmpdir(), "worksphere-test-attachments-"),
);
process.env.ANALYTICS_SERVICE_URL = "http://127.0.0.1:9";
process.env.ANALYTICS_SERVICE_SECRET = "integration-analytics-secret";
process.env.REDIS_URL = "";
process.env.MAIL_HOST = "";
process.env.WEBHOOK_SIGNING_SECRET = "integration-webhook-signing-secret";
