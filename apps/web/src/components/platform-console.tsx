"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  api,
  refreshSession,
  type PlatformOrganization,
  type PlatformOverview,
} from "../lib/api";

type LoadState = "checking" | "denied" | "ready";

export default function PlatformConsole() {
  const router = useRouter();
  const [state, setState] = useState<LoadState>("checking");
  const [token, setToken] = useState("");
  const [overview, setOverview] = useState<PlatformOverview | null>(null);
  const [organizations, setOrganizations] = useState<PlatformOrganization[]>(
    [],
  );
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");

  const load = useCallback(async (accessToken: string) => {
    const [overviewResult, listResult] = await Promise.all([
      api.platformOverview(accessToken),
      api.platformOrganizations(accessToken),
    ]);
    setOverview(overviewResult);
    setOrganizations(listResult.organizations);
  }, []);

  useEffect(() => {
    let current = true;
    void (async () => {
      const session = await refreshSession();
      if (!current) return;
      if (!session || session.user.platformRole !== "PLATFORM_ADMIN") {
        setState("denied");
        return;
      }
      setToken(session.accessToken);
      try {
        await load(session.accessToken);
        if (current) setState("ready");
      } catch (cause) {
        if (current) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Platform overview could not be loaded.",
          );
          setState("ready");
        }
      }
    })();
    return () => {
      current = false;
    };
  }, [load]);

  async function toggleOrganizationStatus(organization: PlatformOrganization) {
    if (busyId || !token) return;
    const nextStatus =
      organization.status === "ACTIVE" ? "SUSPENDED" : "ACTIVE";
    const confirmed = window.confirm(
      `${nextStatus === "SUSPENDED" ? "Suspend" : "Reactivate"} ${organization.name}? ` +
        (nextStatus === "SUSPENDED"
          ? "Its members will immediately lose workspace access."
          : "Its members will regain workspace access."),
    );
    if (!confirmed) return;
    setBusyId(organization.id);
    setError("");
    try {
      await api.setPlatformOrganizationStatus(
        token,
        organization.id,
        nextStatus,
      );
      await load(token);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Organization status could not be updated.",
      );
    } finally {
      setBusyId("");
    }
  }

  async function signOut() {
    await api.logout();
    router.push("/");
  }

  if (state === "checking") {
    return (
      <main className="screen-loader">
        <span className="loader-mark">W</span>
        <p>Checking your platform administrator session…</p>
      </main>
    );
  }

  if (state === "denied") {
    return (
      <main className="screen-loader">
        <div className="empty-state">
          <strong>Platform administration</strong>
          <p>
            This area requires a PLATFORM_ADMIN account. Organization roles do
            not grant platform access.
          </p>
          <Link className="button button-primary" href="/">
            Go to sign in
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="platform-main-panel">
      <header className="topbar" style={{ marginBottom: "22px" }}>
        <div className="breadcrumb">
          <span>WorkSphere Platform</span>
          <span aria-hidden="true">›</span>
          <strong>Administration</strong>
        </div>
        <div className="topbar-actions">
          <span className="module-pill module-tone-admin">PLATFORM ADMIN</span>
          <Link className="button button-secondary" href="/">
            Workspace
          </Link>
          <button
            className="button button-secondary"
            onClick={() => void signOut()}
            type="button"
          >
            Sign out
          </button>
        </div>
      </header>

      <div className="platform-content">
        <section
          aria-label="Platform administration header"
          className="overview-hero"
        >
          <div className="overview-hero-copy">
            <p className="overview-hero-eyebrow">WORKSPHERE · PLATFORM CONSOLE</p>
            <h1>Platform Administration</h1>
            <p>
              Manage multi-tenant organizations, lifecycle status, and global
              platform health.
            </p>
          </div>
          <div className="overview-hero-right">
            <div className="overview-hero-meta">
              <span className="overview-date-pill">
                {overview?.organizations.total ?? 0} Organizations
              </span>
            </div>
          </div>
        </section>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <section className="stats-grid" aria-label="Platform summary">
        <article className="stat-card">
          <div className="stat-topline">
            <span>Organizations</span>
          </div>
          <strong className="stat-value">
            {overview?.organizations.total ?? 0}
          </strong>
          <span className="stat-note">across all tenants</span>
        </article>
        <article className="stat-card">
          <div className="stat-topline">
            <span>Active</span>
          </div>
          <strong className="stat-value">
            {overview?.organizations.active ?? 0}
          </strong>
          <span className="stat-note">
            {overview?.organizations.suspended ?? 0} suspended
          </span>
        </article>
        <article className="stat-card">
          <div className="stat-topline">
            <span>Users</span>
          </div>
          <strong className="stat-value">{overview?.users.total ?? 0}</strong>
          <span className="stat-note">
            {overview?.projects.total ?? 0} projects platform-wide
          </span>
        </article>
      </section>

      <section className="panel portfolio-panel">
        <div className="panel-heading portfolio-heading">
          <div>
            <h2>Organizations</h2>
            <p>
              Platform-wide lifecycle management. Changes are written to the
              organization audit log.
            </p>
          </div>
          <span className="panel-kicker">{organizations.length} shown</span>
        </div>
        {organizations.length ? (
          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Organization</th>
                  <th>Status</th>
                  <th>Owner</th>
                  <th>Members</th>
                  <th>Projects</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {organizations.map((organization) => (
                  <tr key={organization.id}>
                    <td>
                      <strong>{organization.name}</strong>
                      <small>{organization.slug}</small>
                    </td>
                    <td>{organization.status}</td>
                    <td>
                      {organization.owner ? (
                        <>
                          <strong>{organization.owner.name}</strong>
                          <small>{organization.owner.email}</small>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>{organization.counts.members}</td>
                    <td>{organization.counts.projects}</td>
                    <td>
                      <button
                        className="button button-secondary"
                        disabled={busyId === organization.id}
                        onClick={() =>
                          void toggleOrganizationStatus(organization)
                        }
                        type="button"
                      >
                        {busyId === organization.id
                          ? "Saving…"
                          : organization.status === "ACTIVE"
                            ? "Suspend"
                            : "Reactivate"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="task-detail-message" role="status">
            No organizations found.
          </div>
        )}
      </section>
      </div>
    </main>
  );
}
