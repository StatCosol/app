# Payroll precheck reconciliation — 3 December 2026

## Confirmed defects and corrections

- The paysheet uses calculated PF/ESI components; the precheck instead read legacy employee-run summary fields. The loader now uses calculated PF/ESI, preserving explicit zero and falling back to summary fields only when the component is absent.
- AI anomaly queries referenced nonexistent employee basic_salary/gross_salary columns. Salary checks now read BASIC/GROSS components from the selected, client-scoped run. Unknown salary values remain unknown when no run is selected. Existing registration checks remain available. The low-basic heuristic is explicitly advisory, not a statutory minimum-wage finding; wage-base differences are not described as employee/employer contributions.
- A worker with payable days and zero earnings must not appear successfully calculated. The engine rejects this within the employee transaction, and the release precheck raises a HIGH finding for existing zero-pay rows with positive payable days. All-absent/no-payable-days cases remain valid zero calculations with review warnings.

## Validation

- [x] Backend production build.
- [x] 57 focused precheck, anomaly and attendance-pay tests.
- [x] Disposable PostgreSQL tests against current employee columns, selected-run salary components, tenant/run ownership and concurrent deletion/reassignment.
- [x] Broader regression suite: 4,546 tests passed across 425 suites; one test/suite skipped. The payroll path pattern also matched the checkout directory, so this run covered the full backend suite.
- [ ] PR #945 release checks and authorized review. Backend, frontend, payroll-transition and security checks passed on e72ed3bd7; final Docker check pending at this update.
- [ ] Live read-only verification after deployment.

No production data was modified, payroll reprocessed, bank details invented, balances altered or FaceDesk data touched. Existing salary structures and client wage classifications require separate verification before correcting or releasing the affected live run. The files supplied for this defect are Logiq November payroll; Vedha reconciliation remains separate.

## Follow-up: warnings still displayed after deployment

PR #945 deployed successfully at 20:43 IST on 3 December. The supplied screenshot shows a later check at 20:50 with PF/ESI missing warnings. The first fix handled PF/ESI but omitted the engine's PF_EMP/ESI_EMP outputs. The loader now prefers these engine outputs, including explicit zero, and supports PF_WAGES/ESI_WAGES when singular wage-base codes are absent. Legacy PF/ESI and summary-column fallbacks remain; aliases are not summed.

- [x] 26 focused tests, including both code families, explicit zero, conflicting legacy aliases, wage-base aliases and the real missing-deduction rules.
- [x] Backend production build.
- [ ] Follow-up PR release checks, review and deployment.
- [ ] Re-run the live precheck after deployment; verify false warnings disappear while genuine bank, zero-pay and wage findings remain.

No live reprocessing or data changes were performed for this follow-up.

