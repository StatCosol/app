# Contractor Daily Punches — 3 December 2026

## Scope

Adds Contractor → Daily Punches with IST date and assigned-branch filters, worker pagination, punch times/directions, source labels and missing-punch warnings. Only the signed-in contractor's workers in currently authorized branches are returned. The endpoint rechecks active user, tenant, role and branch assignments in the database; caller-supplied ownership fields are rejected.

The endpoint uses a read-only transaction. It does not synchronize, approve, create, edit or delete attendance, FaceDesk, payroll or leave data. No photos, embeddings, matching scores, banking details or other workers' data are returned. No migration is required.

Warnings use accepted/approved punches only. Device AUTO direction remains unspecified rather than inventing IN/OUT. Missing punches can reflect ongoing or overnight shifts; no punch is not an absence determination. Historical workers with an exit date remain visible for eligible dates while branch access remains assigned.

## Verification checklist

- [x] Backend build and 15 focused validation/sequence/access tests.
- [x] Broader Contractor, Time Office and punch regression suite: 573 tests across 42 suites passed (includes the 15 focused tests).
- [x] Six browser tests: desktop 1440px, tablet 768px, mobile 390px; filter cancellation, failure/retry, pagination recovery and IST boundary.
- [x] Full frontend browser suite: 2,241 tests across 231 files passed after adding Daily Punches to the expected Contractor menu destinations. Existing destination-preservation assertions remain intact.
- [x] Production frontend build (existing Sass and bundle-size warnings remain).
- [x] Disposable PostgreSQL integration: contractor/client/branch isolation, revoked assignments, inactive users, date boundaries, employment dates, missing punches, sensitive-data exclusion, pagination and unchanged source punches.
- [x] Review regression: active workers awaiting deletion approval retain their punches and counts; inactive pending-deletion workers remain excluded; rejected deletion and contractor isolation preserve the same evidence. Verified in disposable PostgreSQL after incorporating the latest main update.
- [x] PostgreSQL regression included in CI; browser regression included in Angular test discovery.
- [ ] Release checks on PR commit.
- [ ] Deployment and live read-only verification after merge.

All fixtures were synthetic and used only in local tests. No live records, balances or FaceDesk data were accessed or changed for this implementation.
