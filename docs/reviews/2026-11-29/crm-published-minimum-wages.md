# CRM application of Admin-published minimum wages

## Intended responsibilities

- Admin maintains the shared rate preparation table and explicitly publishes an immutable snapshot for CRM application.
- CRM can apply a published snapshot to a currently assigned client, either as a client default for matching branches or for one branch belonging to that client.
- CRM cannot publish, create, edit, delete or bulk-import shared rates. No access is added to unrelated payroll configuration.

## Implementation and safeguards

- Added an Admin Minimum Wages route and publication control, plus a CRM application form and scoped history.
- Publication requires positive wage amounts, state, skill, effective dates and source. Explicit BASIC_ONLY / unverified-VDA notes block publication.
- Applications accept a published reference, scope, future/current date and reason, never a caller-supplied wage amount.
- Assignment and branch ownership are checked from current database records inside the transaction, reusing its connection. Missing, inactive, deleted and unassigned clients are denied.
- No backdating or application outside the published validity. State must match the selected branch or an active branch of the client. Lookups additionally match worker skill and schedule.
- Branch applications take precedence over client defaults. Latest effective application wins within the matching scope, preserving prior rows. Duplicate application is idempotent.
- Published snapshots and application history cannot be rewritten or deleted. Later source-table edits require a new publication and explicit application to change an existing applied snapshot.
- Contractor wage validation/computation, employee wage validation and the payroll engine consult the applied scope before existing automatic matching. Existing automatic matching remains unchanged where there is no application.
- No salary, attendance, payroll run, payslip, balance or FaceDesk records are modified by applying a rate.

## Verification

- Backend production build and lint: passed.
- Frontend production build: passed (existing Sass deprecation and initial bundle-budget warnings).
- Existing contractor/employee/payroll regression suites: 47 suites / 589 tests passed.
- Focused HTTP permission suites: 75 tests passed (includes existing shared-master role tests).
- Rendered Angular form tests: 10 passed, including 390 / 768 / 1440 px layout checks, scope switching, duplicate clicks, unavailable-history handling and preventing caller-entered amounts. Screenshots visually inspected.
- Disposable PostgreSQL test: passed. Covers Admin publication, current CRM assignments, cross-client/branch rejection, state/skill/schedule/date matching, immutable snapshots, revisions, duplicate application, branch precedence, revoked assignment, incomplete publication rejection, real contractor lookup and payroll engine resolution, and unchanged payroll sentinel.
- Single-connection database pool used for the workflow regression to detect nested connection acquisition.

## Deployment

The additive migration is included in the existing deployment migration runner; the database workflow regression is included in backend CI. It creates only new publication/application metadata tables and indexes. There is no automatic publication, application, backfill or payroll recalculation. Admin must verify and publish the desired rate before CRM can select it.

All validation used isolated fixtures and a disposable local database. No live client records, balances or FaceDesk data were accessed or changed. Production browser verification remains pending deployment and an authorized test scope.
