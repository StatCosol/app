# Shops & Establishments, Warehouse and Contractor checklists

Added on 2026-12-11. This supersedes the statement in `implementation-2026-11-04.md` that these audit types are unavailable.

## What is different about these checklists

The Factory checklists are a copy of supplied exports. **These four were drafted in-house** because no export exists for them. They are a starting point for the audit team to correct, not verified statutory guidance.

| Category | Points | Marks | Listed first for |
| --- | --- | --- | --- |
| Shops & Establishments | 44 | 97 | Shops & Establishments, Warehouse |
| Warehouse | 32 | 70 | Warehouse |
| Labour Laws | 43 | 94 | Shops & Establishments, Warehouse |
| Contractor | 66 | 156 | Contractor |

Source: `backend/src/audits/data/establishment-checklists.ts`.

- **Shops & Establishments** follows the Telangana Shops and Establishments Act 1988. Section numbers and the figures quoted (hours, leave, payment dates, notice) were checked against the published text of the Act. Form numbers under the 1990 Rules could not be confirmed and are left out.
- **Labour Laws** covers the Acts common to any establishment: minimum wages, PF, ESI, bonus, gratuity, maternity, equal pay, POSH, professional tax, labour welfare fund and contract labour engaged by the establishment.
- **Warehouse** covers licences, hazardous goods, fire, storage and handling safety, warehouse labour and stock movement. Many points apply only when the goods or equipment are present; the auditor marks the others Not Applicable, which leaves them out of the score.
- **Contractor** is built around the contractor's monthly wage and attendance sheet: licence and registers, then the sheet itself (attendance, rates against minimum wage, overtime, PF, ESI, professional tax, bonus, leave wages, service charge), then payment and remittances, then welfare. A contractor's wage sheet supplied as a reference shaped the sheet checks: the rule for payable days and days beyond the billed limit, wage protection on a minimum wage revision, the overtime formula, the bases used for ESI and professional tax, amounts billed but left out of net pay, and whether every row is calculated the same way. No names or figures from that sheet are in the code.

The Acts are cited under their existing names, as the Factory checklists do. Whether the references should move to the Labour Codes is a decision for the audit team.

## How audit types map to the checklist

- The checklist type of an audit is its audit type (Factory, Shops & Establishments, Warehouse, Contractor). An audit of a contractor is a Contractor audit whatever unit it was raised under.
- The former placeholder types Factory Vendor, Shops Vendor and Warehouse Vendor are replaced by Contractor.
- Every category remains selectable for every audit. The scope list shows the categories written for the audit's type first; it does not hide the rest.
- Other audit types (Payroll, HR, Safety and so on) have no statutory checklist and keep the document checklist in the workspace.

## Changing the points later

Point ids are `<category>-<serial>` and are stored against saved answers. Add points at the end of a list. Do not reorder or delete rows; reword a point only when its meaning is unchanged. The checklist version label is unchanged by additions, so audits in progress keep opening.

## Where a contractor uploads documents for an online audit

A contractor audit run in online mode asks the contractor for a document against each checklist point. The contractor uploads them at `/contractor/audit-checklist-documents` (the same screen the branch and client portals have at `audit-documents`). The contractor's own `Audit Documents` page is their workboard and has no place for point-wise uploads, so the workboard shows a notice linking each such audit to the upload screen. The notice appears only while the contractor has an online audit with a checklist that is not closed or cancelled.
