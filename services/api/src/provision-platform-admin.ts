import "dotenv/config";
import { PlatformRole, PrismaClient } from "@prisma/client";
import { hashPassword } from "./security/password.js";

/**
 * Safe provisioning for a platform administrator.
 *
 * Platform privileges are never granted automatically: this script is the
 * only path, and it requires explicit operator-supplied environment values.
 *
 *   PLATFORM_ADMIN_EMAIL     (required)
 *   PLATFORM_ADMIN_PASSWORD  (required, at least 16 characters)
 *   PLATFORM_ADMIN_NAME      (optional)
 *
 * The password is read from the environment at runtime and never logged.
 */
const prisma = new PrismaClient();

async function provisionPlatformAdmin() {
  const email = process.env.PLATFORM_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.PLATFORM_ADMIN_PASSWORD;
  const name =
    process.env.PLATFORM_ADMIN_NAME?.trim() || "Platform Administrator";
  if (!email || !email.includes("@")) {
    throw new Error("Set PLATFORM_ADMIN_EMAIL to a valid email address.");
  }
  if (!password || password.length < 16) {
    throw new Error("Set PLATFORM_ADMIN_PASSWORD to at least 16 characters.");
  }

  const passwordHash = await hashPassword(password);
  const user = await prisma.user.upsert({
    where: { email },
    update: { name, platformRole: PlatformRole.PLATFORM_ADMIN },
    create: {
      email,
      name,
      passwordHash,
      platformRole: PlatformRole.PLATFORM_ADMIN,
    },
  });
  console.log(
    `Platform administrator provisioned: ${user.email} (${user.platformRole})`,
  );
}

provisionPlatformAdmin()
  .catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : "Provisioning failed.",
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
