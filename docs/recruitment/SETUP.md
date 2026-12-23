# Scrubado recruitment integration

## Install and test locally

1. Copy the included files into their matching paths in the current `develop` project. This package does not change migration 012 or restore migration 011.
2. Run `npm ci`. `yauzl` is a runtime dependency for DOCX archive structure checks; `@electric-sql/pglite` is a development-only dependency for isolated PostgreSQL tests. AWS SDK dependencies remain in place.
3. Run `node --test tests/*.test.js`. Tests use a disposable local PostgreSQL engine and mocked provider calls. They do not access Neon, send email, or upload to R2.
4. In Cloudflare, select the private `scrubado-applications` bucket, Settings, CORS policy. Add the policy in `r2-cors.json`. These origins must exactly match the browser origins you use. For a preview URL, add its exact origin. Keep public access disabled. Do not attach a public custom domain or enable r2.dev.
5. In your local `.env`, add only:
   ```dotenv
   ENABLE_RECRUITMENT=true
   RECRUITMENT_APP_ORIGIN=http://localhost:8888
   ```
   Use the port Netlify Dev actually serves. Existing Resend/R2 secrets should stay in Netlify. Do not copy blank credential placeholders from `.env.example` into your real `.env`: local blank values can override Netlify values.
6. Run `netlify dev`, and open `http://localhost:8888/apply/` (or the exact origin you configured).
7. Enter your own email, consent, and request a link. Open the delivered link while the dev server is running; click Verify email and continue. Links expire after one hour and work once. The applicant session lasts 12 hours and stays in browser memory only. Reloading or changing browsers requires a new link.
8. Enter partial details, select a small real PNG/JPG/WebP and a PDF or DOCX if needed, then Save draft. Confirm saved upload labels. Request a fresh email link after the one-minute cooldown to confirm saved details resume. A résumé is optional when work history is entered. All uploads are limited to 5 MB.
9. Complete all required fields and agreements, submit, and confirm a reference number. Resubmitting an already submitted application returns its existing success result; it does not create another record. Submitted applications cannot be edited in this flow.
10. Sign in to the existing `/admin/` page with an authorized active `admin` account. Use Cleaner applications > Load applications. Check fields and private downloads. This release deliberately reuses the current `authenticateAdmin` policy; it does not grant `business_admin`/`super_admin` new access or change any other admin routes. If your reviewer uses one of those roles, reconcile that access separately before opening recruitment.

## Production enablement

After the local acceptance flow passes, deploy these changes and use these Functions environment settings for the intended production context:

- `ENABLE_RECRUITMENT=true`
- `RECRUITMENT_APP_ORIGIN=https://scrubado.com` (or the exact canonical origin actually used)
- Existing `DATABASE_URL`, `JWT_SECRET`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, and four R2 settings.

Migration 012 must already be installed in that environment's database. Local tests against one database do not establish production installation. Redeploy after changing Netlify environment values. Open the configured canonical origin; mutating recruitment requests from a different origin are rejected. Keep the flag false for any environment that has not passed acceptance testing. Turning it false also disables the recruitment review endpoints.

## API and behavior

All routes are under `/api/recruitment` (and the corresponding internal `/recruitment` path for Netlify's existing rewrite).

- `GET /config`: availability without exposing configuration.
- `POST /start`: consented start/resume link. Database-enforced quotas: one-minute cooldown and three links/hour per email; 100/hour and 500/day globally. Counts include uncertain provider attempts. A process-local limiter supplements these quotas.
- `POST /verify`: atomically consumes a valid token and returns an applicant JWT with a separate issuer/audience. Tokens travel in URL fragments, not URL query strings or server request logs. Only their digests are stored.
- `GET /me`, `PUT /me`: authenticated draft access. A stale draft revision is rejected rather than silently overwriting a newer save.
- `POST /files`, `POST /files/:id/complete`: authorize temporary browser uploads, verify size and type/structure, and copy accepted bytes to a new private final key. A previous upload URL cannot modify that accepted copy. Concurrent submission/upload changes are serialized on the application row.
- `POST /submit`: final server validation, verified email, complete agreements, Phase 1 selections, ready headshot, and résumé-or-work-history checks.
- `GET /admin/applications`, `GET /admin/applications/:id`, `GET /admin/applications/:id/files/:fileId`: current administrator authentication required. Drafts are excluded. Download links expire in 60 seconds.

Applicant application fields are whitelisted; requests cannot set account roles or cleaner eligibility. This release creates no user/cleaner accounts, runs no background checks, makes no hiring decisions or payments, and implements no approval vote. Existing governance remains separate.

## Upload limitations and cleanup

File validation checks size, image/PDF signatures, and DOCX ZIP structure, entry limits, encryption, and unsupported embedded/macro content. It is not antivirus or a guarantee that a PDF or image is harmless. Downloads use attachment disposition. Original filenames and text are rendered with textContent, never HTML.

Interrupted/replaced uploads and unknown commit outcomes can leave unreferenced objects. Run the dry-run cleanup periodically in the correctly linked environment:

```powershell
netlify dev:exec node scripts/cleanup-recruitment-objects.cjs
```

Review its count, then append `--apply` to delete unreferenced objects older than 48 hours. It never deletes an object still referenced by application metadata, and does not delete application records. This is not a personal-data retention policy; choose and implement a retention policy separately. Do not set a lifecycle rule that deletes the entire applications/ prefix.

Email provider acceptance is not delivery. If sending times out, a token may still arrive; it remains valid. The UI does not claim submission success without a committed backend response. Verification mail only is sent in this release; the receipt is shown on screen, not sent as a separate confirmation email.

## References

- https://developers.cloudflare.com/r2/api/s3/presigned-urls/
- https://developers.cloudflare.com/r2/buckets/cors/
- https://github.com/thejoshwolfe/yauzl
- https://pglite.dev/docs/api
