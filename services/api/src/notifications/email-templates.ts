/**
 * Email subject/body builders.
 *
 * Extracted from the notification processor and invitation router so that
 * wording is versioned in one place. Outputs are byte-identical to the
 * previous inline strings (verified by email-templates.test.ts).
 */

export interface EmailTemplate {
  subject: string;
  text: string;
}

export function notificationEmail(input: {
  title: string;
  body: string;
}): EmailTemplate {
  return {
    subject: input.title,
    text: `${input.body}\n\nOpen WorkSphere to view details.`,
  };
}

export function invitationEmail(input: {
  origin: string;
  token: string;
}): EmailTemplate {
  return {
    subject: "You've been invited to WorkSphere",
    text: `Accept your invitation:\n${input.origin}/?invite=${input.token}\n\nThis link expires in 7 days.`,
  };
}
