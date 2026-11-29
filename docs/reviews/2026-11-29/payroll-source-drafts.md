# Prepare payroll source drafts without changing balances

## Problem

Creating a run always seeded every active employee in the selected scope. A historical source sheet can contain a smaller, verified employee list. Ordinary attendance uploads also synchronize employee leave balances, which is inappropriate when only preparing a source draft for review.

## Change

- `POST /payroll/runs` accepts optional `employeeIds` (1–500 unique UUIDs). Every selected employee must be active and belong to the authorized client, selected branch and payroll category. Validation precedes run creation. Omission retains the current all-active default.
- `POST /payroll/runs/:runId/upload-draft-attendance` uses the existing attendance parser but requires a populated DRAFT run. It saves run inputs and component values while skipping employee leave-ledger and balance synchronization. The response includes `balanceSync: DEFERRED`.
- The separate endpoint fails closed on older replicas during rolling deployment. It uses the existing PAYROLL/ADMIN roles, client scope check and payroll run write lock. It neither demotes processed runs nor accepts submitted/approved runs.
- Ordinary attendance upload and payroll processing behavior are unchanged. This is an API capability; the normal page upload still uses the ordinary endpoint.

## Validation

- 965 payroll tests passed across 72 suites.
- After isolating the new route, all 66 focused selection, attendance, authorization and run-lock regressions passed again.
- Backend production build and changed-file lint passed.
- Synthetic fixtures only. No production payroll was processed, approved or paid. A live request against the pre-release API rejected `employeeIds`; no new run was created. Existing run snapshots were retained for comparison.

## Use after deployment

Select and reconcile source employees first. Create an explicitly named DRAFT using their verified IDs. Upload fixed salary inputs and then attendance through the new draft endpoint. Review source earnings/deductions separately from the configured calculation results. Retain source documents and record discrepancies before using the normal Process/Submit/Approve workflow.

The draft-only mode does not certify source payroll formulas, change statutory settings, approve leave, update bank/payment balances, or publish payslips. Processing later still uses the normal engine and may change calculated amounts or employee balances; it is a separate operation.
