import nodemailer, { type Transporter } from "nodemailer";

export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
}

export interface EmailProvider {
  send(email: OutboundEmail): Promise<void>;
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
    this.transporterInstance ??= nodemailer.createTransport({
      host: process.env.MAIL_HOST,
      port: Number(process.env.MAIL_PORT ?? 1025),
      secure: process.env.MAIL_SECURE === "1",
      auth:
        process.env.MAIL_USER || process.env.MAIL_PASSWORD
          ? {
              user: process.env.MAIL_USER ?? "",
              pass: process.env.MAIL_PASSWORD ?? "",
            }
          : undefined,
    });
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
