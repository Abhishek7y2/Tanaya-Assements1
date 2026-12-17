"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, type AuthUser, type InvitationPreview } from "../lib/api";
import { dateLabel, displayRole } from "../lib/format";

type PortalRoleKey = "owner" | "pm" | "member" | "auditor";

const PORTAL_CARDS: {
  key: PortalRoleKey;
  tone: "purple" | "blue" | "emerald" | "slate";
  icon: string;
  title: string;
  subtitle: string;
  demoEmail: string;
  cta: string;
  features: { icon: string; title: string; detail: string }[];
}[] = [
  {
    key: "owner",
    tone: "purple",
    icon: "🛡",
    title: "Owner & Admin Portal",
    subtitle: "Manage organization operations, teams, and security settings",
    demoEmail: "owner@tanaya.example",
    cta: "Continue to Owner",
    features: [
      {
        icon: "👥",
        title: "Member & Team Governance",
        detail: "Roles, invitations, and workspace access",
      },
      {
        icon: "⚡",
        title: "Analytics & Exports",
        detail: "Delivery health, reports, and webhooks",
      },
      {
        icon: "🔒",
        title: "Secure Audit Controls",
        detail: "Organization settings and audit trail",
      },
    ],
  },
  {
    key: "pm",
    tone: "blue",
    icon: "📋",
    title: "Project Manager Portal",
    subtitle: "Plan projects, milestones, sprints, and team delivery",
    demoEmail: "pm@tanaya.example",
    cta: "Continue to Manager",
    features: [
      {
        icon: "🎯",
        title: "Projects & Milestones",
        detail: "Track timelines, owners, and progress",
      },
      {
        icon: "🗂",
        title: "Board & Calendar",
        detail: "Assign tasks and balance team workload",
      },
      {
        icon: "⚙",
        title: "Workflow Automations",
        detail: "Automate status rules and notifications",
      },
    ],
  },
  {
    key: "member",
    tone: "emerald",
    icon: "💼",
    title: "Team Member Portal",
    subtitle: "Track assigned tasks, collaborate, and update progress",
    demoEmail: "member@tanaya.example",
    cta: "Continue to Member",
    features: [
      {
        icon: "✓",
        title: "My Work & Tasks",
        detail: "View assigned work and due dates",
      },
      {
        icon: "💬",
        title: "Team Collaboration",
        detail: "Threaded comments, mentions, and files",
      },
      {
        icon: "🔔",
        title: "Live Notifications",
        detail: "Real-time updates and activity feed",
      },
    ],
  },
  {
    key: "auditor",
    tone: "slate",
    icon: "📑",
    title: "Auditor Portal",
    subtitle: "Read-only compliance review and organization audit logs",
    demoEmail: "auditor@tanaya.example",
    cta: "Continue to Auditor",
    features: [
      {
        icon: "📜",
        title: "Audit Trail",
        detail: "Inspect security and administrative events",
      },
      {
        icon: "🕒",
        title: "Activity Timeline",
        detail: "Chronological record of workspace changes",
      },
      {
        icon: "🛡",
        title: "Read-Only Compliance",
        detail: "Zero-mutation verification access",
      },
    ],
  },
];

export function LoginScreen({
  onLogin,
}: {
  onLogin: (email: string, password: string) => Promise<void>;
}) {
  const [selectedPortal, setSelectedPortal] = useState<PortalRoleKey | null>(
    null,
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const passwordInputRef = useRef<HTMLInputElement | null>(null);

  const activePortal =
    PORTAL_CARDS.find((card) => card.key === selectedPortal) ?? null;

  function handleSelectPortal(card: (typeof PORTAL_CARDS)[number]) {
    setSelectedPortal(card.key);
    setEmail(card.demoEmail);
    setPassword("WorkSphereDemoPass123!");
    setError("");
    setTimeout(() => {
      passwordInputRef.current?.focus();
    }, 60);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await onLogin(email, password);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to sign in.");
    } finally {
      setSubmitting(false);
    }
  }

  if (!activePortal) {
    return (
      <main className="login-shell portal-login-shell">
        <div className="portal-wrapper">
          <header className="portal-header">
            <p className="portal-eyebrow">WORKSPHERE · TANAYA WORKSPACE</p>
            <h1 id="login-heading">Welcome to WorkSphere</h1>
            <p className="portal-subtitle">
              Choose your portal to continue to the correct workspace login.
            </p>
          </header>

          <section aria-label="Role login portals" className="portal-grid">
            {PORTAL_CARDS.map((card) => (
              <article
                className={`portal-card portal-tone-${card.tone}`}
                key={card.key}
              >
                <div className="portal-card-top">
                  <div className="portal-icon-box" aria-hidden="true">
                    {card.icon}
                  </div>
                  <h2>{card.title}</h2>
                  <p>{card.subtitle}</p>
                </div>

                <ul className="portal-feature-list">
                  {card.features.map((feature) => (
                    <li className="portal-feature-item" key={feature.title}>
                      <span className="portal-feature-icon" aria-hidden="true">
                        {feature.icon}
                      </span>
                      <div>
                        <strong>{feature.title}</strong>
                        <small>{feature.detail}</small>
                      </div>
                    </li>
                  ))}
                </ul>

                <button
                  className={`portal-cta portal-cta-${card.tone}`}
                  onClick={() => handleSelectPortal(card)}
                  type="button"
                >
                  {card.cta} <span aria-hidden="true">→</span>
                </button>
              </article>
            ))}
          </section>
        </div>
      </main>
    );
  }

  return (
    <main className="login-shell">
      <section
        aria-labelledby="portal-signin-title"
        className="login-card portal-signin-card"
      >
        <div className="portal-signin-head">
          <button
            className="button button-secondary"
            onClick={() => {
              setSelectedPortal(null);
              setError("");
            }}
            type="button"
          >
            ← All portals
          </button>
          <span
            className={`portal-active-badge portal-badge-${activePortal.tone}`}
          >
            {activePortal.title}
          </span>
        </div>

        <h1 className="portal-signin-title" id="portal-signin-title">
          Sign in to {activePortal.title}
        </h1>
        <p className="login-copy">
          Portal account: <strong>{activePortal.demoEmail}</strong>
        </p>

        <form className="login-form" onSubmit={submit}>
          <label htmlFor="email">Work email address</label>
          <input
            autoComplete="username"
            id="email"
            name="email"
            onChange={(event) => setEmail(event.target.value)}
            placeholder={activePortal.demoEmail}
            required
            type="email"
            value={email}
          />
          <label htmlFor="password">Password</label>
          <input
            autoComplete="current-password"
            id="password"
            name="password"
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Enter your password"
            ref={passwordInputRef}
            required
            type="password"
            value={password}
          />
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <button
            className="button button-primary login-submit"
            disabled={submitting}
            type="submit"
          >
            {submitting ? "Signing in…" : "Continue"}
            <span aria-hidden="true">→</span>
          </button>
        </form>

        <p className="login-help">
          Use your workspace credentials or switch portals using All portals.
        </p>
        <div className="login-footer">
          Protected by WorkSphere session security
        </div>
      </section>
    </main>
  );
}

export function InviteScreen({
  token,
  user,
  onAcceptAuthenticated,
  onAcceptNewUser,
  onBackToLogin,
}: {
  token: string;
  user: AuthUser | null;
  onAcceptAuthenticated: () => Promise<void>;
  onAcceptNewUser: (name: string, password: string) => Promise<void>;
  onBackToLogin: () => void;
}) {
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [name, setName] = useState(user?.name ?? "");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    setLoading(true);
    setLoadError("");
    api
      .validateInvitation(token)
      .then((response) => {
        if (!current) return;
        setPreview(response.invitation);
        if (!response.valid) {
          setLoadError(
            response.invitation.status === "EXPIRED"
              ? "This invitation has expired. Ask an organization owner to resend it."
              : response.invitation.status === "REVOKED"
                ? "This invitation has been revoked."
                : response.invitation.status === "ACCEPTED"
                  ? "This invitation has already been accepted."
                  : "This invitation is no longer valid.",
          );
        }
      })
      .catch((cause: unknown) => {
        if (current) {
          setLoadError(
            cause instanceof Error
              ? cause.message
              : "This invitation could not be validated.",
          );
        }
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [token]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    if (!user && password !== confirmPassword) {
      setError("Passwords do not match.");
      setSubmitting(false);
      return;
    }
    try {
      if (user) await onAcceptAuthenticated();
      else await onAcceptNewUser(name.trim(), password);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "This invitation could not be accepted.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="login-shell">
      <section className="login-card" aria-labelledby="invite-heading">
        <a
          className="login-brand"
          href="#login"
          aria-label="WorkSphere sign in"
        >
          <span className="brand-square">
            <svg
              fill="none"
              height="20"
              viewBox="0 0 32 32"
              width="20"
              xmlns="http://www.w3.org/2000/svg"
            >
              <circle
                cx="16"
                cy="16"
                r="12.5"
                stroke="rgba(255,255,255,0.35)"
                strokeWidth="1.8"
              />
              <path
                d="M8.5 11.5L12.2 21.5L16 13.5L19.8 21.5L23.5 11.5"
                stroke="#FFFFFF"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2.5"
              />
              <circle cx="24.5" cy="7.5" fill="#38BDF8" r="2.2" />
            </svg>
          </span>
          <span>
            WorkSphere<small>WORKSPACE OS</small>
          </span>
        </a>
        <div className="login-orb" aria-hidden="true">
          ✦
        </div>
        <p className="login-eyebrow">ORGANIZATION INVITATION</p>
        <h1 id="invite-heading">
          {preview ? `Join ${preview.organization.name}` : "Join organization"}
        </h1>
        <p className="login-copy">
          Accept this invitation to access your organization workspace.
        </p>

        {loading ? (
          <p className="text-sm text-slate-500" role="status">
            Validating invitation…
          </p>
        ) : loadError ? (
          <>
            <p className="form-error" role="alert">
              {loadError}
            </p>
            <button
              className="button button-primary login-submit"
              onClick={onBackToLogin}
              type="button"
            >
              Back to sign in
            </button>
          </>
        ) : preview ? (
          <>
            <dl className="invite-meta">
              <div>
                <dt>Invited email</dt>
                <dd>{preview.email}</dd>
              </div>
              <div>
                <dt>Role</dt>
                <dd>{displayRole(preview.role)}</dd>
              </div>
              <div>
                <dt>Expires</dt>
                <dd>{dateLabel(preview.expiresAt)}</dd>
              </div>
            </dl>
            <form className="login-form" onSubmit={submit}>
              {user ? (
                <p className="form-note">
                  Signed in as {user.email}. Accepting will add this
                  organization to your workspace.
                </p>
              ) : (
                <>
                  <label htmlFor="invite-name">Full name</label>
                  <input
                    autoComplete="name"
                    id="invite-name"
                    maxLength={120}
                    onChange={(event) => setName(event.target.value)}
                    required
                    value={name}
                  />
                  <label htmlFor="invite-password">Password</label>
                  <input
                    autoComplete="new-password"
                    id="invite-password"
                    minLength={12}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="At least 12 characters"
                    required
                    type="password"
                    value={password}
                  />
                  <label htmlFor="invite-confirm-password">
                    Confirm password
                  </label>
                  <input
                    autoComplete="new-password"
                    id="invite-confirm-password"
                    minLength={12}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    required
                    type="password"
                    value={confirmPassword}
                  />
                </>
              )}
              {error && (
                <p className="form-error" role="alert">
                  {error}
                </p>
              )}
              <button
                className="button button-primary login-submit"
                disabled={
                  submitting ||
                  Boolean(
                    user &&
                    user.email.trim().toLowerCase() !==
                      preview.email.trim().toLowerCase(),
                  )
                }
                type="submit"
              >
                {submitting ? "Accepting…" : "Accept invitation"}
                <span aria-hidden="true">→</span>
              </button>
            </form>
          </>
        ) : null}
        <div className="login-footer">
          Protected by WorkSphere session security
        </div>
      </section>
    </main>
  );
}
