# Contractor monthly documents and invoice check

13 December 2026 | Local verification only

- Monthly uploads and tasks lists the six baseline documents, CRM requirements, applicable active audit document types, previously uploaded types and additional billing and audit evidence. Site inspections are excluded from the document library. Optional types stay outside monthly completion counts.
- Use the branch and month selectors before uploading. Audit documents recognises unassigned matching monthly evidence and the two muster roll labels. Existing audit-specific decisions and statutory point submissions remain separate.
- A new monthly attendance workbook uses its saved reference for the branch approval request. If a workbook was uploaded from an audit or needs a retry, use the saved attendance button. Reuse checks contractor, client, branch, month, file eligibility and current attendance. No payroll is approved by uploading a file.
- Invoice check and payroll lists evidence for the branch and payroll version. Enter the gross wage component only. The comparison is local and does not extract or approve the full invoice, calculate tax, or authorize payment.

## Local checks

- Backend production build and changed backend lint passed.
- Contractor suite passed 571 tests. The focused suite then passed all seven tests after adding an XLSX fixture, six of which were already included in 571.
- Frontend production build passed with existing style warnings and an initial bundle warning of 813.39 kB versus 750 kB.
- Contractor unit selection passed 17 tests. Headless Chromium passed 70 tests across seven files. These sets overlap.
- No live data, FaceDesk, balances or payroll runs were modified.

- Disposable local PostgreSQL 18 passed scoped checklist, current invoice evidence isolation across vendors, branches, months and synthetic markers, and parallel same-document attendance retries (one batch). The test used minimal tables with simulated user scope and employee lookup.

## Release verification pending


- Test the upload, branch approval, payroll version and document review sequence on staging. Verify a returned document can be corrected in its original workflow.
- Deploy the backend before the frontend. The earlier backend expects the file bytes on an attendance submission.
