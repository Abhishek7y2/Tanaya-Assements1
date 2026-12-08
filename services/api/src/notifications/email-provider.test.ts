import { describe, expect, it } from "vitest";
import { buildSmtpTransportOptions } from "./email-provider.js";

describe("buildSmtpTransportOptions", () => {
  it("defaults to the local Mailpit-style plain SMTP profile", () => {
    const options = buildSmtpTransportOptions({ MAIL_HOST: "mailpit" });
    expect(options.host).toBe("mailpit");
    expect(options.port).toBe(1025);
    expect(options.secure).toBe(false);
    expect(options.auth).toBeUndefined();
    expect(options.tls.rejectUnauthorized).toBe(true);
    expect(options.connectionTimeout).toBe(10_000);
    expect(options.socketTimeout).toBe(20_000);
  });

  it("enables implicit TLS on port 465 and with MAIL_SECURE=1", () => {
    expect(
      buildSmtpTransportOptions({
        MAIL_HOST: "smtp.example.com",
        MAIL_PORT: "465",
      }).secure,
    ).toBe(true);
    expect(
      buildSmtpTransportOptions({
        MAIL_HOST: "smtp.example.com",
        MAIL_PORT: "587",
        MAIL_SECURE: "1",
      }).secure,
    ).toBe(true);
  });

  it("includes credentials only when configured and honours TLS opt-out", () => {
    const options = buildSmtpTransportOptions({
      MAIL_HOST: "smtp.example.com",
      MAIL_USER: "mailer",
      MAIL_PASSWORD: "runtime-only-secret",
      MAIL_TLS_REJECT_UNAUTHORIZED: "0",
    });
    expect(options.auth).toEqual({
      user: "mailer",
      pass: "runtime-only-secret",
    });
    expect(options.tls.rejectUnauthorized).toBe(false);
  });

  it("falls back to safe defaults for invalid numbers", () => {
    const options = buildSmtpTransportOptions({
      MAIL_HOST: "smtp.example.com",
      MAIL_PORT: "not-a-port",
      MAIL_CONNECTION_TIMEOUT_MS: "-5",
      MAIL_SOCKET_TIMEOUT_MS: "99999999",
    });
    expect(options.port).toBe(1025);
    expect(options.connectionTimeout).toBe(10_000);
    expect(options.socketTimeout).toBe(20_000);
  });
});
