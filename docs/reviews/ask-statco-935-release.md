# Ask StatCo confirmed actions — PR #935

## Implemented workflows

| Module | Confirmed actions | Required boundary |
| --- | --- | --- |
| Payroll | Create an explicitly selected employee draft; submit an already processed run; CCO approve/reject; authorized revert | Existing calculation, leave/OT checks, prechecks and maker/checker permissions remain. Review shows employee count and financial totals; changed run or employee values invalidate the preview. |
| Attendance | Submit/correct manual attendance; approve selected pending manual records | Client/branch scope and payroll-period locks; FaceDesk and other device attendance are rejected. No leave accrual or payroll recalculation. |
| Compliance | Submit existing evidence; CRM correction; resubmit; CRM approve | Required evidence, assigned client/branch/contractor and workflow stage checked again at confirmation. Test evidence produces no operational notifications. |
| Audit | Assign an existing audit to an active auditor; CRM approve report; separately publish report | Assigned CRM only. Latest report, hold and stage checked. Publication saves the issued PDF through the existing governed-report service. |
| Admin | Edit compliance-master name, active flag and frequency | ADMIN only; explicit values and global scope in preview. No inferred statutory configuration. |
| Earlier PR workflows | Invoice receipt; support status; registration/request submission and review; confirmed presentation preferences | Same session-bound confirmation, role and scope enforcement. |

These are the supported action set, not arbitrary access to every module operation. Payroll calculation/import, evidence attachment uploads and downloads continue through their existing pages. Employee/contractor CRUD, arbitrary Admin settings, and autonomous software or financial-rule learning are outside this release.

## Confirmation and integrity

- The language model can prepare a proposal only. Execution requires the separate Confirm action; a chat message saying “confirm” cannot execute it.
- Proposals expire after ten minutes and belong to the authenticated user/session. Role, assignment, record scope and record revision are checked again.
- Domain writes, proposal completion and action audit commit together. A repeat confirmation returns the original result; a failed transaction is safe to retry using the same proposal.
- Test and actual scope must match for payroll, compliance and audit actions. This is not permission to create test records in a real payroll period: use isolated environments for release testing.
- Compliance email events enter the existing daily digest outbox. The existing one-summary-per-recipient/day rule and 10:30 AM IST schedule remain.

## Validation results (2 December 2026)

4,455 backend tests passed (one existing skipped test); all coverage thresholds passed. Fourteen rendered browser tests passed. Both production builds, changed-file lint and all three disposable database scripts passed. No live mutation tests were run.

## Reproducible validation

- Backend unit suite with the repository's coverage thresholds; focused assistant input/role/tool-routing tests.
- Production backend and frontend builds; changed-file lint.
- Rendered Ask StatCo tests verify invoice and all five new module confirmation cards, double clicks, uncertain responses and account switching.
- Disposable PostgreSQL scripts: `validate-assistant-actions-db.cjs`, `validate-assistant-helpdesk-db.cjs`, `validate-assistant-modules-db.cjs`. All are wired into CI.
- Database scenarios include stale payroll totals, permissions and branch scope, calculation-stage gates, correction/resubmission/approval, device-attendance exclusion, audit assignment, archived report bytes, rollback, retry and concurrent confirmation.
- Payroll approval database tests use the real transition writer with controlled calculation/precheck gates; the payroll regression suite separately tests those gates. The test does not calculate or release a real salary.
- Notification delivery uses a local stub and verifies two updates produce one daily summary. No SMTP messages are sent by the disposable database tests.

## Deployment and rollback

1. Require successful checks on the final PR commit and an authorized reviewer approval. Merge through the protected branch.
2. Deploy backend and frontend together. The existing deploy migration list includes `20261202_assistant_action_proposals.sql`; it is additive and must complete before enabling actions.
3. Actions remain disabled by default. Set `ASK_STATCO_ACTIONS_ENABLED=true` only after the deployment and migration succeed. Existing Ask StatCo AI configuration is still required. `ASK_STATCO_DISABLED=true` disables the entire assistant.
4. Verify capability lists and harmless previews with authorized accounts. Complete write verification in an isolated test tenant/environment, not actual payroll or FaceDesk records.
5. Roll back action availability by setting `ASK_STATCO_ACTIONS_ENABLED=false`. Preserve proposal/audit tables and already committed business records; do not replay or delete completed actions during rollback.

No production business records, balances, attendance/device data or FaceDesk data were changed during development. Live post-deployment write validation is not claimed by these local tests.

## Review correction (3 December 2026)

Explicit null check-in/check-out values are rejected, including when confirming a proposal saved by the previous validator. Omitted values preserve existing punches; valid time replacements still work. The regression covers both fields, persisted punch values and confirmation previews in the disposable database. Validation: 224 focused tests, backend build, changed-file lint and the five-module database suite passed. Actual attendance and FaceDesk data were not accessed.
