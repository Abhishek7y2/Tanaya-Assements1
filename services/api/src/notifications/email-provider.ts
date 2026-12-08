import nodemailer, { type Transporter } from "nodemailer";

export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
}

export interface EmailProvider {
  send(email: OutboundEmail): Promise<void>;
}

export interface SmtpTransportOptions {
  host: string;
  port: number;
  secure: boolean;
  auth?: { user: string; pass: string };
  tls: { rejectUnauthorized: boolean };
  connectionTimeout: number;
  greetingTimeout: number;
  socketTimeout: number;
}

function parseBoundedInt(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

/**
 * Build SMTP transport options from runtime environment. Pure and testable:
 * credentials are only taken from the environment at runtime, never logged.
 * `secure: true` (implicit TLS) applies to port 465 or MAIL_SECURE=1; for
 * STARTTLS on other ports set MAIL_TLS_REJECT_UNAUTHORIZED=0 only for
 * providers with self-signed certificates (not recommended in production).
 */
export function buildSmtpTransportOptions(
  env: NodeJS.ProcessEnv = process.env,
): SmtpTransportOptions {
  const port = parseBoundedInt(env.MAIL_PORT, 1025, 1, 65_535);
  const secure = env.MAIL_SECURE === "1" || port === 465;
  const user = env.MAIL_USER?.trim();
  const pass = env.MAIL_PASSWORD;
  return {
    host: env.MAIL_HOST?.trim() || "localhost",
    port,
    secure,
    ...(user || pass ? { auth: { user: user ?? "", pass: pass ?? "" } } : {}),
    tls: { rejectUnauthorized: env.MAIL_TLS_REJECT_UNAUTHORIZED !== "0" },
    connectionTimeout: parseBoundedInt(
      env.MAIL_CONNECTION_TIMEOUT_MS,
      10_000,
      1,
      120_000,
    ),
    greetingTimeout: parseBoundedInt(
      env.MAIL_GREETING_TIMEOUT_MS,
      10_000,
      1,
      120_000,
    ),
    socketTimeout: parseBoundedInt(
      env.MAIL_SOCKET_TIMEOUT_MS,
      20_000,
      1,
      300_000,
    ),
  };
}

class ConsoleEmailProvider implements EmailProvider {
  async send({ to, subject }: OutboundEmail): Promise<void> {
    console.log(
      JSON.stringify({
        level: "info",
        message: "email_sent_console",
        to,
        subject,
      }),
    );
  }
}

class SmtpEmailProvider implements EmailProvider {
  private transporterInstance: Transporter | undefined;

  private transporter(): Transporter {
    this.transporterInstance ??= nodemailer.createTransport(
      buildSmtpTransportOptions(),
    );
    return this.transporterInstance;
  }

  async send(email: OutboundEmail): Promise<void> {
    await this.transporter().sendMail({
      from: process.env.MAIL_FROM ?? "WorkSphere <no-reply@worksphere.local>",
      to: email.to,
      subject: email.subject,
      text: email.text,
    });
  }
}

let consoleProvider: EmailProvider | undefined;
let smtpProvider: EmailProvider | undefined;

export function getEmailProvider(): EmailProvider {
  if (process.env.MAIL_HOST?.trim()) {
    smtpProvider ??= new SmtpEmailProvider();
    return smtpProvider;
  }
  consoleProvider ??= new ConsoleEmailProvider();
  return consoleProvider;
}

export async function sendEmail(email: OutboundEmail): Promise<void> {
  await getEmailProvider().send(email);
}
