import { beforeEach, describe, expect, it } from "vitest";
import {
  createRefreshToken,
  hashRefreshToken,
  issueAccessToken,
  refreshTokenMatches,
  verifyAccessToken,
} from "./tokens.js";

describe("session tokens", () => {
  beforeEach(() => {
    process.env.AUTH_ACCESS_TOKEN_SECRET =
      "unit-test-secret-value-at-least-32-bytes";
  });

  it("signs and verifies short-lived access tokens", () => {
    const token = issueAccessToken("user-1", "session-1");

    expect(verifyAccessToken(token)).toMatchObject({
      sub: "user-1",
      sid: "session-1",
    });
    expect(verifyAccessToken(`${token}tampered`)).toBeNull();
  });

  it("creates opaque refresh tokens and stores only their digest", () => {
    const { sessionId, token } = createRefreshToken();
    const digest = hashRefreshToken(token);

    expect(token.startsWith(`${sessionId}.`)).toBe(true);
    expect(digest).not.toContain(token);
    expect(refreshTokenMatches(token, digest)).toBe(true);
    expect(refreshTokenMatches(`${token}x`, digest)).toBe(false);

    const rotated = createRefreshToken(sessionId);
    expect(rotated.sessionId).toBe(sessionId);
    expect(rotated.token).not.toBe(token);
  });
});
