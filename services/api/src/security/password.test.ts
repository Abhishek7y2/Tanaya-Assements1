import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "./password.js";

describe("password hashing", () => {
  it("stores a salted scrypt hash and verifies the correct password", async () => {
    const hash = await hashPassword("local-demo-passphrase-01");

    expect(hash).toMatch(/^scrypt\$/);
    expect(hash).not.toContain("local-demo-passphrase-01");
    await expect(
      verifyPassword("local-demo-passphrase-01", hash),
    ).resolves.toBe(true);
    await expect(verifyPassword("wrong-passphrase-01", hash)).resolves.toBe(
      false,
    );
  });

  it("rejects malformed hashes and short passwords", async () => {
    await expect(verifyPassword("anything", "not-a-hash")).resolves.toBe(false);
    await expect(hashPassword("short")).rejects.toThrow(
      "at least 12 characters",
    );
  });
});
