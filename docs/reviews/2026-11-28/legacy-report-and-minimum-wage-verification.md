# Legacy report reconstruction and minimum-wage permissions

Date: 28 November 2026 (IST). PR: #898.

## Release fix

The database regression still expected the removed "archived PDF is unavailable" error. Its assertion now checks that a nonexistent report cannot be reconstructed, and the regression exercises a published legacy report without an archive.

## Verified locally

- Backend production build and lint passed.
- 40 suites / 539 tests passed across audits, automation, admin and minimum-wage HTTP permissions.
- Disposable PostgreSQL regression passed, including existing publication immutability, score retention, transaction rollback and review-remarks checks.
- Real legacy PDF rendering produced seven pages with 12 selected observations and 24 evidence references. Every page has the dated red reconstruction warning. All seven rendered pages were visually inspected: warning, headers, body and footers remain readable without overlap.
- An unselected thirteenth observation is excluded. Reconstruction performs no writes and does not create an archived publication.
- The real durable accepted-correction follow-up and output refresh succeed against the isolated database, retain the submitted score of 62 and report version 1, and return a marked reconstruction. Re-running the completed job does not repeat its work. Synthetic fixtures send no notifications.
- Existing archived reports still return their original bytes; corrupt archives fail integrity checks rather than falling back to reconstruction.
- Admin can create, update, delete and bulk-import nationwide wage rates. CRM, Client, Branch, Contractor, Auditor, Payroll, CCO, CEO, Employee, Accounts and unknown/missing roles are denied all four mutations before a repository write. Admin, CRM, Client and Contractor retain list/lookup access.

## Boundaries

These are isolated automated/database checks, not production browser verification. Minimum-wage HTTP tests use an injected test identity with the real role guard and a stubbed repository. The accepted-correction fixture seeds an accepted correction, exercises the real follow-up/output services, and adapts NC closure and activity logging; the existing NC service unit suites cover acceptance itself. Attachment references are verified, not binary attachment downloads.

All database fixtures were created in a disposable loopback database and their schema was removed by the test. No production data, actual balances or FaceDesk data was accessed or changed. No emails were sent. The generated sample PDF and page images are local evidence under output/pr898-verification and are not deployed.

Release checks and reviewer approval must pass on the updated PR head before deployment. Live download verification remains a post-deployment read-only check.
