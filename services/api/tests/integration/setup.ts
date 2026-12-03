import "dotenv/config";

if (!process.env.TEST_DATABASE_URL) {
  throw new Error(
    "Set TEST_DATABASE_URL in services/api/.env before running database integration tests.",
  );
}

// Ensure both the test fixture client and the API readiness probe use the isolated test database.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.AUTH_ACCESS_TOKEN_SECRET ??=
  "integration-test-only-secret-at-least-32-bytes";
