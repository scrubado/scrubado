# Hiring status update

This update adds a separate, internal hiring workflow. Existing application submission state, verification, drafts and uploads are unchanged. Existing submitted applications appear as New without a backfill. Any active `admin` can change the stage independently. Roles other than `admin` are not granted access by this update.

Stages: New, Under review, First interview, Second interview, Trial clean, Approved, Declined. Admins may move between stages or reopen a decision. These are tracking labels, not a background-check or interview enforcement engine. Each actual change requires a 1–1000 character note and records the admin identity/email snapshot, timestamp, previous/new stage, and revision in the same transaction. The UI confirms Approved/Declined decisions. Approval never creates users, activates cleaners, assigns jobs, initiates payments, or sends email.

## Install locally first

1. Copy the package's files into matching project paths. Existing package dependencies are sufficient; run `npm ci` if needed.
2. Run `node --test tests/*.test.js`.
3. Check ONLY the new migration on the known development endpoint:

   ```powershell
   node scripts/migrate-recruitment-hiring.cjs --expected-host=ep-blue-river-b5csk0ph.c-7.us-east-2.aws.neon.tech
   ```

4. If it reports pending and the host is your development database, install ONLY 013:

   ```powershell
   node scripts/migrate-recruitment-hiring.cjs --expected-host=ep-blue-river-b5csk0ph.c-7.us-east-2.aws.neon.tech --apply
   ```

   The script reads the existing `.env` and uses the existing verified-TLS database client. It refuses mismatched endpoints, missing 012 records, pre-existing unrecorded hiring tables, or a different 013 checksum. Do not replace `.env` with `.env.example`.

5. Add `ENABLE_RECRUITMENT_HIRING=true` to local `.env`, restart Netlify Dev, then sign into `/admin/`.
6. Load a submitted application. Change stage with a note; confirm history and saved status after reloading. Open the same application in two tabs: a stale tab must reject a conflicting save and offer Reload status.
7. Confirm the application still displays as submitted and its private downloads work. Approved does not activate a cleaner.

## Production rollout

The production migration ledger has unrecorded older migrations. **Do not run the general `scripts/migrate.js`, setup, seed, or baseline scripts for this update.** The baseline work remains paused and this package does not change it.

1. Keep production `ENABLE_RECRUITMENT_HIRING` absent or `false` until ready. Existing application viewing/downloads remain available while the hiring flag is off.
2. In Neon's SQL Editor, explicitly choose the production branch/database (previously confirmed host `ep-steep-dawn-b5lx5fwv.c-7.us-east-2.aws.neon.tech`). Run the COMPLETE `docs/recruitment/install-hiring.sql`, not the bare numbered migration. This single transaction installs 013 plus its ledger entry. If it errors, stop and review; do not manually insert a ledger row or repeatedly run fragments. Issue ROLLBACK if the editor reports an aborted transaction.
3. Expect the result `013 | 013-recruitment-hiring.sql | executed`. Do not rerun the SQL installer after success.
4. Commit/push reviewed files through develop and a PR to main. Wait for a successful published production deployment.
5. Set `ENABLE_RECRUITMENT_HIRING=true` for Production, including Functions scope, and redeploy. Keep it false in other contexts until each is configured/tested. Existing `ENABLE_RECRUITMENT` must also be true; mutating requests must use the configured canonical origin.
6. Test a clearly identified test application with an authorized production admin; confirm stage change, history and private downloads. Status updates intentionally persist, so use a test record for testing.

## Access, history and recovery

- Only authenticated active admins can read hiring history. Applicants' existing `/me` endpoint excludes hiring metadata and internal notes.
- The server derives the actor from verified admin authentication and rechecks active admin status inside the transaction. Clients cannot supply another actor.
- Updates lock the application and compare an integer hiring revision. Stale requests receive 409, including ambiguous retries after a possibly committed response. Reload status before retrying; do not assume an error means the write did not commit.
- History is append-only for normal UPDATE/DELETE operations. Database owners retain administrative control; this is not tamper-proof against database owners. History foreign keys intentionally restrict deletion of referenced applications/admins. Deactivate admins instead of deleting them. A future retention workflow must handle these records deliberately; do not casually bypass the trigger.
- Changes and history are atomic. If history insertion fails, the status change rolls back.
- History loads 50 changes at a time, with stable revision-based paging. A repeated save of the current stage creates no extra history entry.
- Stage corrections create new history entries. No UI exists to edit/delete history. Do not include sensitive screening findings or credentials in notes.
- Disable `ENABLE_RECRUITMENT_HIRING` and redeploy to stop hiring updates without removing data. Earlier application review continues. Do not drop tables to roll back the UI.
- No new libraries or production data credentials are bundled. This change does not provision Kristen's account or change other financial/operational approval routes.
