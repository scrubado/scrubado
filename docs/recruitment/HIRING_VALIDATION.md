# Hiring workflow validation — December 26, 2026

- Full regression run: `node --test tests/*.test.js` — 176 passed, 0 failed, 0 skipped (159 previous tests plus 17 hiring/installer tests).
- New tests use isolated PGlite PostgreSQL with the actual migration 012 and 013 SQL. No live database, email provider or R2 credentials were used.
- Verified all seven stages, default New for existing submissions, independent active-admin decisions, immutable history and actor snapshots, optimistic revisions, rejected stale writes, history paging, invalid data rejection, drafts/withdrawn exclusion, applicant privacy, feature gating, HTTP authentication/origin enforcement, and rollback when history insertion fails.
- Concurrent service requests use a serialized connection fixture; this checks stale revision handling but is not a native PostgreSQL multi-session lock stress test. Production uses application row locks and actor SHARE locks within a transaction.
- Both targeted CLI installer and complete Neon SQL installer tested. Checksum is consistent. Failure to insert the ledger record rolls back new tables; reapplying the SQL installer is rejected; the CLI recognizes an already installed matching migration.
- Headless Chromium check passed with mocked API responses: login, all seven status options, save/history display, text-only note rendering, stale conflict and reload, confirmation for Approved, existing download controls, disabled feature state, and sign-out clearing. No browser JavaScript errors observed.
- Compared package contents against the supplied develop ZIP. Old migrations and the consolidated baseline are unchanged. Package manifests and lockfile are unchanged; no new application dependencies.

Not performed: live deployment, production migration, live multi-admin testing, or account provisioning. Follow HIRING_SETUP.md for development installation first and the explicit production rollout. Application approval is a recorded hiring decision, not cleaner activation or completion of screening.
