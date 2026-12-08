# Contributing to WorkSphere

## Branch workflow

1. Branch from `master`: `feat/<short-name>`, `fix/<short-name>`, or
   `docs/<short-name>`.
2. Keep changes in small, reviewable commits (see commit conventions below).
3. Open a pull request using the PR template; link the issue when one exists.
4. `master` must stay green: merge only when all five CI jobs pass —
   Node quality, Python tests and lint, API integration tests, Docker Compose
   build, Playwright smoke tests.
5. Never force-push to `master`. History of released commits is preserved.

## Commit conventions

Conventional, imperative subjects with a body explaining _why_:

```
feat(api): add organization settings and audit log APIs

- OWNER-only rename writes an audit record
- Tenant-scoped, role-gated reads
```

Prefixes: `feat`, `fix`, `chore`, `docs`, `test`, `refactor`. One concern per
commit; tests and docs for a feature travel with the feature where practical.

## Review checklist

- Authorization is enforced server-side (never frontend-only); tenant ids in
  routes are always checked against membership.
- Stale-write protection (`expectedVersion`) for versioned entities.
- Async work persists a durable row before enqueueing (stable job ids).
- No secrets or real credentials in code, logs, screenshots, or fixtures;
  synthetic data only (`*.example`, `*.example.test`).
- Tests added for new behavior (unit/integration/e2e as appropriate) and the
  relevant suites run locally before requesting review.
- Docs/OpenAPI updated when contracts change
  (`node scripts/generate-openapi.mjs`).

## Local verification

See `docs/RUNBOOK.md` for running the stack and `docs/assessments/evidence-index.md`
for the exact test commands. Format with Prettier before pushing
(`npm run format:check` must pass).

## Recommended branch protection (repository settings)

These are recommendations for the repository owner — they must be enabled in
GitHub settings (not enforceable from code):

- Require a pull request before merging to `master` (no direct pushes).
- Require status checks: all five CI jobs.
- Require branches to be up to date before merging.
- Block force pushes; require linear history or squash merges.
- Require at least one approving review for non-trivial changes.
