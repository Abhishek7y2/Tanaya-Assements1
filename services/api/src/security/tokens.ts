import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const ISSUER = "worksphere-api";
const AUDIENCE = "worksphere-web";
const ACCESS_TOKEN_SECONDS = 15 * 60;

export interface AccessTokenClaims {
  sub: string;
  sid: string;
  iat: number;
  exp: number;
  iss: typeof ISSUER;
  aud: typeof AUDIENCE;
}

function signingSecret(): Buffer {
  const secret = process.env.AUTH_ACCESS_TOKEN_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) {
    throw new Error("AUTH_ACCESS_TOKEN_SECRET must contain at least 32 bytes.");
  }
  return Buffer.from(secret);
}

function sign(value: string, secret: Buffer): Buffer {
  return createHmac("sha256", secret).update(value).digest();
}

export function issueAccessToken(userId: string, sessionId: string): string {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(
    JSON.stringify({ alg: "HS256", typ: "JWT" }),
  ).toString("base64url");
  const payload: AccessTokenClaims = {
    sub: userId,
    sid: sessionId,
    iat: now,
    exp: now + ACCESS_TOKEN_SECONDS,
    iss: ISSUER,
    aud: AUDIENCE,
  };
  const body = `${header}.${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
  return `${body}.${sign(body, signingSecret()).toString("base64url")}`;
}

export function verifyAccessToken(token: string): AccessTokenClaims | null {
  try {
    const [encodedHeader, encodedPayload, encodedSignature, extra] =
      token.split(".");
    if (
      !encodedHeader ||
      !encodedPayload ||
      !encodedSignature ||
      extra !== undefined
    )
      return null;

    const header: unknown = JSON.parse(
      Buffer.from(encodedHeader, "base64url").toString("utf8"),
    );
    if (
      typeof header !== "object" ||
      header === null ||
      !("alg" in header) ||
      header.alg !== "HS256" ||
      !("typ" in header) ||
      header.typ !== "JWT"
    )
      return null;

    const body = `${encodedHeader}.${encodedPayload}`;
    const expected = sign(body, signingSecret());
    const actual = Buffer.from(encodedSignature, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
      return null;

    const claims: unknown = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8"),
    );
    if (
      typeof claims !== "object" ||
      claims === null ||
      !("sub" in claims) ||
      typeof claims.sub !== "string" ||
      !("sid" in claims) ||
      typeof claims.sid !== "string" ||
      !("iat" in claims) ||
      typeof claims.iat !== "number" ||
      !("exp" in claims) ||
      typeof claims.exp !== "number" ||
      !("iss" in claims) ||
      claims.iss !== ISSUER ||
      !("aud" in claims) ||
      claims.aud !== AUDIENCE ||
      claims.exp <= Math.floor(Date.now() / 1000) ||
      claims.iat > Math.floor(Date.now() / 1000) + 60
    )
      return null;

    return claims as AccessTokenClaims;
  } catch {
    return null;
  }
}

export function createRefreshToken(existingSessionId?: string): {
  sessionId: string;
  token: string;
} {
  const sessionId = existingSessionId ?? randomBytes(24).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  return { sessionId, token: `${sessionId}.${secret}` };
}

export function hashRefreshToken(token: string): string {
  return createHmac("sha256", "worksphere-refresh-token-hash-v1")
    .update(token)
    .digest("hex");
}

export function refreshTokenMatches(
  token: string,
  storedHash: string,
): boolean {
  const actual = Buffer.from(hashRefreshToken(token), "hex");
  const expected = Buffer.from(storedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export const refreshSessionLifetimeMs = 30 * 24 * 60 * 60 * 1000;
