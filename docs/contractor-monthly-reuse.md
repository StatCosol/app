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
