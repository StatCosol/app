# PR 977 review fixes

Waiting on others now requires a nonempty, fully reviewed checklist and zero unreviewed documents in the audit's client/branch/vendor/period scope. Reuploaded corrections retain their highest priority. Outstanding document reviews open the documents tab. Checklist pending counts follow the existing submission guard: PENDING, UPLOADED, or nonempty automated remarks not yet verified, including nullable verification flags.

Validation: 12 Auditor unit tests; disposable PostgreSQL checks for all unfinished states, completed review, branch and contractor uploads, cross-client/vendor/period isolation, quarterly periods, empty checklist and auditor assignment. No live fixtures or changes to actual records, balances or FaceDesk. Backend build and targeted lint checked before push.
