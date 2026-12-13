# Contractor monthly documents and invoice check

13 December 2026 | Local verification only

- Monthly uploads and tasks lists the six baseline documents (attendance, wages, overtime, PF, ESI and PT), mandatory invoice, CRM requirements, required active audit document types, previously uploaded types and additional billing and audit evidence. Site inspections are excluded from the document library. Optional types stay outside monthly completion counts.
- Use the branch and month selectors before uploading. Audit documents recognises unassigned matching monthly evidence and the two muster roll labels. Existing audit-specific decisions and statutory point submissions remain separate.
- A new monthly attendance workbook uses its saved reference for the branch approval request. If a workbook was uploaded from an audit or needs a retry, use the saved attendance button. Reuse checks contractor, client, branch, month, file eligibility and current attendance. No payroll is approved by uploading a file.
- Invoice check and payroll lists evidence for the branch and payroll version. Enter the gross wage component only. Submission records the server comparison with payroll gross, including any difference, against the current invoice, contractor register and approved batch. CRM approval and auditor verification require the same evidence. This does not extract invoice values, approve tax, adjust wages or authorize payment. A system attendance batch still needs the contractor register, and reuse preserves the current pending or approved system batch.

## Local checks

- Backend production build and changed backend lint passed.
- Contractor suite passed 576 tests across 43 suites.
- Frontend production build passed with existing style warnings and an initial bundle warning of 813.39 kB versus 750 kB.
- Contractor unit selection passed 18 tests. Headless Chromium passed 71 tests across seven files. These sets overlap.
- No live data, FaceDesk, balances or payroll runs were modified.

- Disposable local PostgreSQL 18 passed scoped checklist, current invoice evidence isolation across vendors, branches, months and synthetic markers, parallel same-document attendance retries (one batch), comparison with no active audit, stale invoice blocking and system attendance retention. The test used minimal tables with simulated user scope and employee lookup.

## Release verification pending


- Test the upload, branch approval, payroll version and document review sequence on staging. Verify a returned document can be corrected in its original workflow.
- Coordinate the backend and frontend rollout. Older clients cannot send the comparison on submission. Identify submitted and CRM-approved payroll versions without the recorded comparison before rollout. Reviewers must return those versions for recalculation and fresh submission before approval or verification. No historical checks are fabricated.

## Invoice Verification • 13 December 2026

- Contractor opens Invoice Verification from the menu or monthly uploads with the branch and month selected. Use the existing files and calculated payroll version. Enter the invoice reference, pre-tax charge and gross wage amount. A correction can be resubmitted with the original files if only the declared amounts were wrong.
- CRM checks the uploaded invoice and attendance against the declarations. Request correction requires a reason. Approval requires acknowledgement and a clear comparison. A changed file, attendance approval or payroll version needs fresh verification. Invoice approval records a decision only. It never releases funds.
- LegitX and BranchDesk can review comparisons and download the CSV within their assigned scope. The report covers the selected monthly branch and contractor, including the current version's history.
- Automated checks compare the declared amounts, approved attendance, saved payroll calculations and available document comparison outcomes. This page does not extract amounts from PDFs. Sunday extras and missing rate-card totals need reconciliation before approval.
- Local checks passed for 589 backend tests, 86 Chromium checks and 18 overlapping frontend unit tests. Browser fixtures exercised submission, return, resubmission, approval, read-only results and CSV generation at 390, 820 and 1366 pixels. Production builds passed with frontend style and initial bundle warnings (814.08 kB against 750 kB).
- Disposable PostgreSQL verified scope, synthetic file exclusion, a blocked overcharge, required correction remarks, resubmission, concurrent approval and stale evidence. No production records were used for these checks.
- Before release, confirm file access in each portal on staging and follow the coordinated rollout notes above. Existing payroll event storage is reused.
