# Client-first operational queues

The Auditor dashboard previously repeated a client for every vendor audit. It now starts with one card per client, showing audit, branch and status counts and the earliest due date. Opening the client reveals its audits and a branch filter. Returning to all clients or changing clients resets branch selection and pagination. Audit IDs and the existing workspace actions are preserved.

The shared My Work / Action Queue follows the same hierarchy across Auditor, CRM, PayDek, Contractor, CCO, CEO and Admin. Client and Branch start with their own permitted branches. Branch details show the individual tasks and existing source links. Company-level and general tasks remain reachable without inventing a branch or client. Additional filters are collapsed initially.

## Verification checklist

| Check | Evidence / status |
| --- | --- |
| One client card for multiple vendor audits | Browser regression passed |
| Client → branch → correct audit rows | Browser regression passed |
| Back navigation clears obsolete branch/page | Browser regression passed |
| Audit counts include later API pages | 501-audit fixture passed; deterministic SQL tie-breaker added |
| Failed audit reload clears stale results | Browser regression passed |
| Nine portal roles use appropriate company/branch entry point | Shared browser regressions passed |
| Desktop, tablet, mobile layouts | 1440, 768, 390px browser assertions and screenshots |
| Shared counts cover all tasks, not first 25 rows | Local PostgreSQL integration with 80 tasks passed |
| Overdue / correction counts follow selected view | Local PostgreSQL integration passed |
| Foreign-client tasks excluded | Identity-derived scope checked against PostgreSQL fixtures |
| Synthetic NC on actual audit excluded | PostgreSQL fixture passed |
| General work remains reachable | Browser and PostgreSQL checks passed |
| Release build and automated checks | See linked PR checks and release evidence |
| Production verification | Pending deployment; no production writes performed |

## Coverage boundaries

This change covers operational work queues shared across portals, plus the AuditXpert dashboard shown in the report. It does not claim that every specialized screen has been redesigned. Historical payroll-run tables, evidence registers, report lists and individual approval editors remain record-level views. CRM's dashboard due-record table and CCO's escalation detail table are separate follow-up candidates; their backend aggregation and scope should be checked before changing their presentation.

No audit assignment, approval, payroll, balance or FaceDesk data is changed. Tests use mocked browser responses and a separate localhost PostgreSQL cluster with temporary tables rolled back at completion. The PostgreSQL regression is also included in CI.
