# AuditXpert schedule workflow — 6 December 2026

Status: implemented and locally validated; deployment and live acceptance remain pending.

## User workflow

Client → Schedule → Branch → Audit type → Online / Offline workspace.

- A schedule is an explicit parent programme with component audits. It is not inferred from a shared client/month and is not counted once per contractor.
- CRM can allocate explicitly selected, unallocated audit assignments into a new programme or add them to an existing matching programme. Components can have different audit types and contractors. Client, period, branch presence and actual/test scope must match.
- New client-wide assignment batches create a parent for their newly created components. Already existing assignments are not silently reassigned.
- Auditor lists expose only that auditor's assigned components, even within a shared programme. The dashboard and Conduct Audit route use the same hierarchy. Legacy unallocated work stays available, labelled as awaiting schedule allocation.
- Online work opens the document queue; offline work opens the checklist/evidence workspace. Existing statutory sections remain available through Statutory audit entry. Missing statutory catalogue sections are not invented or represented as covered.

## AI review

- The user explicitly authorized evidence processing with the app's configured AI provider on 6 December 2026.
- Online drafts use authorized, mapped documents. Explicit checklist document links take precedence over filename/type matching. Test and actual document markers remain separated.
- Offline drafts use current-revision artifacts attached to checklist points plus the auditor's brief.
- Reads are bounded to eight files per request, existing size limits and partial PDF text/OCR extraction. Images can be sent for vision. The UI discloses these limits. This is assistance, not certification that every page has been verified.
- Unreadable evidence cannot produce an automatic compliant suggestion. Existing protection against treating unreviewed online documents as compliant remains.
- Suggestions preserve mode, auditor brief, source references and hashes. A changed/unavailable source blocks accepting that draft. Fieldwork revision and report-state guards still apply.
- AI drafts do not submit, approve, publish, or change scores by themselves. The auditor accepts or edits point decisions and submits; the existing governed CRM approval/publication path and archived PDF protections remain.
- Audit/mode switching cancels pending UI requests and discards stale drafts. AI tests mock the provider; no live model-quality certification is claimed.

## Verification

| Check | Result |
|---|---|
| Backend production build | Passed |
| Frontend production build | Passed; existing Sass deprecation and initial-bundle budget warnings |
| Backend lint | Passed |
| Full backend suite | 4,642 passed, 1 skipped; 429 suites passed |
| Full browser suite | 2,338 passed; 241 files passed |
| CI frontend Node unit suite | 699 passed; 57 files passed |
| Responsive hierarchy | Desktop 1440, tablet 768, mobile 390 passed |
| Disposable PostgreSQL programme test | Passed; explicit membership, mixed types, assigned scope, actual/test isolation, rollback, unchanged scores, synthetic deletion |
| Disposable PostgreSQL issued-report integrity test | Passed; 62% score retained, immutable PDF versions, CRM approval/publication remarks, corrections and failure rollback |

The first broad browser runs exposed an existing language-switcher test's fixed 50 ms delay. The test now waits for the actual async language change; production language code was not changed. The final full run passes.

## Release and live follow-up

- PR #967 release correction: replaced the schedule-selection ternary statement with an explicit `if/else` to satisfy frontend lint. Frontend lint and the five responsive/scope schedule tests pass locally after this correction.
- Additive migration: `20261206_audit_programmes.sql`, included in the deployment migration list and boot compatibility DDL. No data backfill, payroll changes, notification sends or FaceDesk mutations.
- Deployment order: run the included additive migration before the application rollout, then perform separate test-scope acceptance. If a code rollback is needed, retain the additive programme tables and their data; do not delete assignments or evidence.
- Confirm required CI and review before merging/deployment.
- After deployment, create only explicitly isolated test assignments, allocate a multi-type schedule, then verify Online and Offline draft → auditor decisions/submission → CRM approval/publication → Client/Branch report visibility.
- Live external-provider behaviour and live end-to-end acceptance are pending. Local fixtures and database assertions do not stand in for those checks.
