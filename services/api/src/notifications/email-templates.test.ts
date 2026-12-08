import { describe, expect, it } from "vitest";
import { invitationEmail, notificationEmail } from "./email-templates.js";

describe("email templates (legacy-compatible output)", () => {
  it("keeps the notification email subject and footer byte-identical", () => {
    expect(
      notificationEmail({
        title: "Task assigned to you",
        body: "Ada assigned you a task.",
      }),
    ).toEqual({
      subject: "Task assigned to you",
      text: "Ada assigned you a task.\n\nOpen WorkSphere to view details.",
    });
  });

  it("keeps the invitation email body and expiry line byte-identical", () => {
    expect(
      invitationEmail({
        origin: "http://localhost:3001",
        token: "invite-token-123",
      }),
    ).toEqual({
      subject: "You've been invited to WorkSphere",
      text: "Accept your invitation:\nhttp://localhost:3001/?invite=invite-token-123\n\nThis link expires in 7 days.",
    });
  });
});
