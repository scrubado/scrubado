# Validation — December 22, 2026

- `node --test tests/*.test.js`: 159 passed, 0 failed, 0 skipped.
- Recruitment tests use disposable PGlite PostgreSQL, the actual migration 012, and mocked email/storage providers. They cover draft and submission constraints, single-use verification, expiry, authorization, ownership, stale saves, email quotas, provider failures, and upload validation.
- Storage-specific tests cover signed length/type headers, short expiry, validated copies under private final keys, actual size mismatches, and DOCX archive structure.
- Headless Chromium UI check passed using mocked API responses: request link, verify, save draft, sign out, resume from a fresh link, select upload, submit, show reference, no browser storage for session tokens, cleared URL fragment, and no horizontal overflow at 390px. No browser JavaScript errors were observed.
- `npm audit --omit=dev`: zero reported vulnerabilities. Existing development-only audit findings are outside this change; no forced dependency downgrade was applied.
- Compared the package against the supplied project ZIP. Applied SQL files, migration runner and Git attributes remain unchanged.

These checks do not establish live Netlify routing, email delivery, R2 browser CORS, production database installation, or reviewer account access. Follow SETUP.md and complete its live acceptance flow before enabling recruitment publicly. No deployment or live application submission was performed here.
