"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api, type AuthUser, type InvitationPreview } from "../lib/api";
import { dateLabel, displayRole } from "../lib/format";

export function LoginScreen({
  onLogin,
}: {
  onLogin: (email: string, password: string) => Promise<void>;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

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

  return (
    <main className="login-shell">
      <section className="login-card" aria-labelledby="login-heading">
        <a
          className="login-brand"
          href="#login"
          aria-label="WorkSphere sign in"
        >
          <span className="brand-square">W</span>
          <span>
            WorkSphere<small>WORKSPACE OS</small>
          </span>
        </a>
        <div className="login-orb" aria-hidden="true">
          ✦
        </div>
        <p className="login-eyebrow">SECURE WORKSPACE ACCESS</p>
        <h1 id="login-heading">Welcome to WorkSphere</h1>
        <p className="login-copy">
          Sign in to continue to your organization workspace.
        </p>
        <form className="login-form" onSubmit={submit}>
          <label htmlFor="email">Work email address</label>
          <input
            autoComplete="username"
            id="email"
            name="email"
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@company.com"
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
          Demo access uses accounts created by the local seed script.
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
          <span className="brand-square">W</span>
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
