# AuditXpert contextual action dashboard — 7 December 2026

Replaced the Auditor dashboard route with a schedule-context action feed. Each card names the client, explicit schedule (or clearly labelled standalone assignment), branch, audit type and contractor. Actions open the exact audit and documents, corrected evidence, checklist or report tab. Documents remain inside the audit workspace.

Included: mapped uploads awaiting review, resubmitted corrections, outstanding correction uploads, missing required checklist evidence, pending report submission, CRM holds/returns/review/publication status, current AI drafts and recorded AI failures, overdue/due-today/next-seven-day filters, client/vendor/schedule search, pagination, incomplete-scope warning and retry/error states. Counts represent audit components rather than files. AI drafts still require auditor verification. Published reports do not hide outstanding correction actions.

Validation:
- 499 backend audit tests passed (33 suites), including 14 new dashboard tests.
- 11 rendered frontend checks passed, including 390/768/1440px layouts, scoped links, date rendering, filters, pagination, stale refresh cancellation and failed-load recovery.
- Disposable local PostgreSQL checks passed: assigned-auditor restriction; synthetic audit, programme and NC exclusions; explicit schedule membership; current AI evidence revisions; report deadline eligibility; SELECT-only dashboard queries.
- Backend and frontend production builds passed. Frontend has existing Sass deprecation and 807 kB initial-bundle warning (below 900 kB error budget).
- Targeted frontend/backend lint passed. Screenshots saved beside this report.

No production records or live fixtures were created or changed. Balances and FaceDesk were not accessed. Local database fixtures were dropped and the local test database server stopped.

Limitations / deployment checks still pending:
- Live read-only verification after deployment, including permissions and click-through under the portal shell.
- Historical AI failures without the new stored failure marker are not guessed. New failed checklist AI drafts carry that marker.
- This is current actionable state, not a historical notification delivery log. It sends no emails and does not change the one-summary-per-recipient-per-day policy.
- Uninitialised checklists show preparation required instead of claiming all evidence is present.
