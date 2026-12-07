# Existing checklist readiness and evidence mapping — 7 December 2026

Verified the released source catalogue and its retained import provenance (docs/reference/auditxpert/implementation-2026-11-04.md): 17 Factory categories, 1,121 points, catalogue factory-exports-2026-11-04-v1. The operational catalogue contains 13 audit types: Factory 45; Shops 38; Contractor 45 plus configured contractor requirements; Labour 37; FSSAI 37; Payroll 39; HR 39; Gap 36; Safety 39; Transport 38; Warehouse 39; E-marketing 37; Other 30.

The dashboard now resolves the same type/client/contractor template as the audit workspace without initializing or rewriting any audit. Existing documents are matched against those template codes even before per-audit checklist rows exist. Existing audit rows take precedence; available extra points are reported without automatically appending or resetting them. Factory audits link directly to the imported statutory catalogue with auditId selected; existing saved category scope is preserved. No category is selected based on a guessed jurisdiction, vendor or filename.

Checklist availability is separate from evidence availability and review completion. Site-inspection points are not labelled missing document uploads. Uploaded points and unverified automated remarks remain review-pending and cannot imply report readiness. A genuinely unknown audit type is identified as missing a matching configuration, not a demand to upload existing files again.

Validation: 46 dashboard/template unit tests; 12 rendered browser tests including saved statutory deep-link and mobile/tablet/desktop; disposable PostgreSQL scope/revision/read-only checks; backend and frontend builds; targeted lint. Source workbooks, saved audit answers, IDs, scores, evidence and history were not rewritten. No production writes, live test fixtures, payroll/balance changes or FaceDesk access.

This change is a read-only runtime association, not a production backfill. Deployment and live read-only acceptance remain pending. The previously documented source catalogue exclusions are not silently filled with invented scored points; applicability remains an explicit auditor decision.
