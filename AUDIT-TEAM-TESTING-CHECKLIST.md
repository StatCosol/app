# Audit team testing checklist

Last updated: 17 December 2026. Local synthetic data only; production was not accessed.
Round 2 (16–17 December): six test agents, then each fix checked by a separate agent before its PR (#1091–#1104).

**How the percentages are worked out:** Verified = 1, Partly = 0.5, Not tested = 0, divided by the workflows listed.
"Verified" means the workflow was run against the built app with the roles involved and its result checked. Opening a page does not count.
The fixes named below count as tested on their own branch; they reach users only after their PR is merged and deployed.

| Module | Verified | Partly | Not tested | Complete |
|---|---|---|---|---|
| AuditXpert (Auditor) | 11 | 6 | 0 | 82% |
| CRM | 13 | 0 | 0 | 100% |
| BranchDesk | 9 | 3 | 0 | 88% |
| LegitX | 8 | 1 | 1 | 85% |
| ConTrack (audit documents and corrections only) | 5 | 1 | 0 | 92% |
| CCO (audit samples) | 8 | 1 | 0 | 94% |
| Screens (all modules) | 1 | 3 | 0 | 63% |
| **All** | | | | **88%** |

## AuditXpert (Auditor)

| Workflow | State | Evidence |
|---|---|---|
| Schedule an audit; duplicates refused; reassignment | Verified | Live, 3 simultaneous requests and overlapping reassignments. #1060 |
| Several branches and contractors on one schedule | Verified | Live: client-wide and one by one, requests at the same moment, a contractor added later, audit numbers past 999, and who can open each audit |
| Factory Part A/B, fire and safety, FSSAI and other categories | Verified | Local PostgreSQL with all 21 factory categories in physical and online modes. See the factory checks below. |
| Checklist preparation, mapping, versioning | Partly | Scope changes and stale catalogue and answer edits tested locally. Migration of saved answers to a newer catalogue remains untested. |
| Online contractor document mapping | Partly | Rejection and correction routing run live |
| Evidence upload and site inspection | Partly | Upload and review checked live. #1088 local Chromium checks passed for offline answers and evidence. After a save conflict and a temporary verification failure, the answer waits for retry while other points sync. Matching answers clear on retry and different answers remain flagged. Physical device verification pending. |
| AI verification and remarks | Verified | Run live against a stand-in AI service: good, refused, failed, unusable and missing replies; point drafts, cross-register check, workspace suggestions, observation and summary. The quality of a real model's remarks was not tested |
| Scores | Verified | Independently recomputed both weighted factory scores and checked persisted totals after simulated corrections. Prior checks covered revision. A CRM query that corrects a point now publishes the corrected score: live, including simultaneous replies. #1091 |
| Finding, correction, resubmission, verification | Verified | Live for branch findings, documents and workspace points. #1054, #1064 |
| Approval reversal with history | Verified | Live: reversal, correction, carry-forward of corrected copies, back-to-back scheduling, a 90 MB file. Independent check of all 8 items. #1094 |
| Submit, reopen, submit again | Verified | Live, including audits that were stuck. #1056 |
| CCO sample or re-check before publication | Partly | Database script and UI specs. #1059 |
| Published PDF unchanged by a revision | Verified | Live |
| Dashboard next step, uploads, overdue | Partly | Live for new uploads and next step. #1058. Local database checks cover AI alerts after online replacements, changes to site notes and files, scope changes, interrupted reviews and submission. Live verification of these alerts is pending. |
| Alerts open the exact audit | Partly | My Work links followed; search results open general lists |
| Auditor isolation | Verified | Other auditor refused, live |
| Workspace shows the real state of points, NCs, scores and carried documents | Verified | Live at 375 and 1366 px; carried-forward rule checked on 15 database cases and its query plan. #1101 |

### Factory checks · 17 December 2026

- Local synthetic data only. Both the auditor and auditee loaded the same 1,537 points across 18 supplied categories and three internal drafts. Fire Force, Arms Act and Dangerous Machine stayed marked as internal drafts.
- Each mode saved all points, raised one finding per category and produced a matching report appendix. Physical inspection used site evidence. Online review used a sample approved upload and a missing requirement in each category, with other points marked inapplicable for this fixture.
- The physical score was 3,338 / 3,396 (98.29%). The online score was 56 / 114 (49.12%). These different fixtures test the scoring rules. They do not measure any actual business.
- Simulating acceptance of the findings allowed final submission and preserved both scores and appendices. This test stops before CRM approval and publication.
- The Auditor assignment filters now retain branch, contractor and period choices while searching, and refresh contractor choices on branch change. Verified in local Chromium.

## CRM

| Workflow | State | Evidence |
|---|---|---|
| Audit scheduling and reassignment | Verified | Previous run #1060. Local retest after #1082 covered exact branch and contractor pairs, delayed responses and lookup retries. See below. |
| Audit report review, return, approval | Verified | Live: a decision on a report changed after opening is refused (409). #1100 |
| Monthly document review, return, approval | Verified | Live. #1061 |
| Filings queue, totals, Excel, history | Verified | Live, Excel opened and read. #1063 |
| Filing tasks reach the CRM first, or the branch without a CRM | Verified | Live and CI database script. #1071 |
| Monthly registers checked before publishing | Verified | Live for each role, CI database scripts, followed in the browser. #1073 |
| Renewal lists and totals | Verified | Live. #1062 |
| Add and renew a registration | Verified | Live. #1062 |
| Amendments | Verified | Live: overdue work in progress continues, submitted work is listed, repeated decisions refused. #1100 |
| Reminders and escalation | Verified | Rolled-back runs of the real jobs before and after the fix; no message sent. Removed branches, approved tasks and closed audits get none; one expired-licence task; no repeats on the same India day. #1096 |
| Filing decisions | Verified | Live: one decision wins, lost reminders send nothing, lost uploads leave no file. #1100 |
| Dashboard tiles open lists that match their numbers | Verified | Live. #1095 |
| Registration requests | Verified | Live: approval only through the review; declining or asking for correction needs a reason the branch can read. #1102 |

### CRM scheduling retest · 17 December 2026

- [x] Local Chromium at 390, 768 and 1440 px. Branch A listed two active contractors and branch B listed only the shared contractor in the coverage preview. Confirmation used the reviewed preview and a changed due date required a fresh preview.
- [x] The individual form waits for branch mappings, ignores late responses after A → B → A and allows retries after failed branch or contractor requests. A confirmed empty list is distinct from a failed lookup.
- [x] Disposable PostgreSQL. Three active branches, one without eligible contractors. Exactly three branch–contractor pairs were saved under one schedule. Two concurrent confirmations created a single batch. Repeated submissions, changed mappings, conflicting auditors, access checks and rollback passed.
- [ ] After deployment, check the updated selector on the live CRM form without saving a schedule.

## BranchDesk

| Workflow | State | Evidence |
|---|---|---|
| Monthly upload, correction, resubmission, approval | Verified | Live. #1061 |
| Users of several branches | Verified | Live on monthly compliance. #1061 |
| Audit corrections | Verified | Live. #1054 |
| Audit evidence for returned points | Verified | Live and followed in the browser. #1064 |
| Returns and filings: upload proof | Verified | Live and followed in the browser. #1067, #1069 |
| Checklist of an online or on-site audit | Verified | Live: Factory 1537, Shops 87, Warehouse 119, Contractor 66 points, the same as the auditor; other branches refused |
| Registrations, renew-by date, worker limit | Partly | Server live; screen by spec. #1062 |
| Smart upload when the branch changes | Partly | Specs only. #1061 |
| Safety documents | Verified | Live: branch picker; each document counts only for its own requirement and current period; CRM files against a chosen requirement. #1097 |
| Preview and download of every document type | Partly | Notice attachments, repository files and evidence open with the sign-in; Excel and Word keep their names. #1098, #1104. Not every page checked |
| Documents returned for re-upload | Verified | Live: CRM returns listed with remarks (#1099); auditor returns reach the branch, which resubmits; the auditor accepts or sends back (#1104) |
| Observations only after publication | Verified | Live, including revisions and same-day republication. #1103 |

## LegitX

| Workflow | State | Evidence |
|---|---|---|
| Renewal tasks | Verified | Live. #1062 |
| Calendar, reminders, compliance summary | Verified | Live and CI database script. #1062 |
| Client isolation on those pages | Verified | Live. #1062 |
| Filings | Partly | Company-user refusal live; proof link by spec. #1063 |
| Checklist of an online or on-site audit | Verified | Live: the same points as the auditor for all four audit types; other clients refused |
| Audit list and published report | Verified | Live: only issued reports and scores reach client and contractor logins. #1093 |
| Audit approvals | Not tested |  |
| Dashboard counts | Verified | Live: counts match the pages behind them. #1081, #1092 |
| Observations only after publication | Verified | Live. #1103 |
| Re-upload inbox and evidence links | Verified | Live: client-level returns, sign-in file links. #1104 |

## ConTrack (audit documents and corrections only)

| Workflow | State | Evidence |
|---|---|---|
| Correct a finding | Verified | Live: sent, corrected, verified by the auditor, final submit. The finding names its checklist point |
| Submit an audit document | Verified | Live: upload, return, upload again, accept; the My Work task opens and closes with it |
| Checklist of an online or on-site audit | Verified | Live: the same 66 points as the auditor; on-site is read-only; other contractors and clients refused |
| Branch findings never go to a contractor | Verified | Live. #1054 |
| Carried-forward documents labelled | Verified | Both copy forms recognised. #1101 |
| Screens | Partly | Audit, checklist and correction pages opened at 1366px and 390px; uploads run through the server, not clicked |

## CCO (audit samples)

| Workflow | State | Evidence |
|---|---|---|
| Sample selection | Verified | Live: several non-compliances, an auditor's first reports, correction. Random share checked on 200 reports in a rolled-back transaction. High or critical findings not run live |
| Review before publication | Verified | Live: publishing is blocked, one review per revision, invalid scores and stale revisions refused, held reports refused |
| Corrections requested, then checked again | Verified | Live. #1059 |
| Recall after publication | Verified | Live: the client keeps the issued PDF until the correction is published; both issues are kept |
| CCO is told what is waiting | Verified | Live: notice and dashboard count, for the responsible CCO only |
| Full report opened by the CCO | Verified | Live, and on screen at 375px and 1366px |
| Cancel and delete requests | Verified | Live: request, approve, reject; the CRM is told the decision |
| Other roles and other CCOs refused | Verified | Live: six roles and a second CCO |
| Screens | Partly | Dashboard and report review used live. Layout only for the other pages |

## Screens (all modules)

| Workflow | State | Evidence |
|---|---|---|
| Desktop | Partly | Only pages touched by the fixes |
| Phone | Partly | Layout of every menu page in the six portals measured at 375px. Workflows: monthly compliance, CRM renewals, LegitX renewal tasks. Pop-up forms and menus open above the Ask StatCo button: `ask-button-layering.browser.spec.ts` |
| Tablet | Partly | Layout of every menu page in the six portals measured at 768px. No workflow run |
| Portal headers | Tested | Six portals, 14 widths from 320px to 1920px. `small-screens.browser.spec.ts` |

## Pull requests

| PR | Fixes |
|---|---|
| #1054 | Corrections reach the branch that has to make them |
| #1056 | Reopened audits can be submitted again |
| #1058 | Auditor dashboard opens the right next step |
| #1059 | A recalled report is checked again before its correction is published |
| #1060 | Duplicate schedules refused; open work follows the assigned auditor |
| #1061 | Returned documents stay in correction; the right branch opens |
| #1062 | Real registration renewals on every portal |
| #1063 | Filing proof opens; every overdue filing is listed |
| #1064 | The branch is asked for evidence on Non-complied audit points |
| #1067, #1069 | The CRM or the branch can upload filing proof |
| #1068 | Ask StatCo no longer covers the menu on a phone |
| #1071 | Filing tasks go to the CRM first |
| #1073 | The CRM checks a monthly register before the company sees it |
| #1075 | Phone and tablet layout of every portal |
| #1077 | The CCO is told what is waiting and can read the full report |
| #1079 | Contractor, branch and client portals follow the auditor's checklist |
| #1081 | LegitX counts published audits as completed and shows the published score |
| #1082 | Audits for several branches and contractors can be scheduled together |
| #1083 | Pop-up forms and menus open above the Ask StatCo button |
| #1085 | AI checks stop waiting, keep good drafts, explain failures and hide identity numbers |
| #1088 | Offline auditor work is sent reliably when the connection returns |
| #1089 | Auditors stay signed in during an offline site audit |
| #1091 | The right score is published after a CRM query corrects a point |
| #1092 | Dashboard counts match the pages behind them |
| #1093 | Clients and contractors see only what is issued to them |
| #1094 | Reversals and corrections on audit documents |
| #1095 | CRM dashboard tiles open matching lists |
| #1096 | No wrong or repeated reminders |
| #1097 | Each safety document counts only for its own requirement |
| #1098 | Notice attachments and repository files open with the sign-in |
| #1099 | Branches see documents the CRM returned; readable lists |
| #1100 | One CRM decision wins on reports and filings |
| #1101 | Auditor and contractor screens show what is really there |
| #1102 | Registration requests stay in the CRM review, with reasons |
| #1103 | Observations hidden until the findings are published |
| #1104 | Returned files go to the branch or client; working re-upload inboxes |

## Decisions needed

1. Does recording a new validity date finish the renewal filing, or is an acknowledgement required first?
2. Should T-5 and T-2 filing reminders also go to the branch? They go to admins only.
3. What deadline applies to statutory audit findings?

### Decided 16–17 December

- Observations stay hidden from client, branch and contractor logins until the findings are published.
- The CRM may still replace proof and the acknowledgement number on an approved filing; the branch cannot.
- An auditor-returned branch document goes to the branch, a company-level one to the client; contractor documents stay with the contractor.

## After deployment

- Audits corrected by a CRM query before #1091 keep their old score; #1091 has a read-only query to list them.
- Production holds daily duplicate "expired licence" tasks from before #1096; plan a one-off clean-up.
- Some safety documents the CRM uploaded before #1097 will read MISSING; the branch re-files them against their requirement.

## Known and not yet fixed

- LegitX at 320px: the header search button touches the logo. 360px and wider is clear.
- BranchDesk and ConTrack at 320px: the logo is only 40px wide.
- BranchDesk monthly compliance and uploads on a phone: long document names are cut short in the list.
- Message pop-ups cover the Logout button until they close.
- A few filters stay narrow: CRM heatmap client, branch observations severity (tablet).
- Deleting an audit whose workspace was opened is refused only when the CCO approves it, because its checklist already exists. Cancel it instead.
- Reports approved through Ask StatCo also tell the CCO; unit tested with the other approval paths, not run live.
- The CCO's report screens can show a later score for a report that was published without one.
- Contractors hear about a correction only through My Work, not through a notification.
- Search results in CRM and LegitX open general lists, not the record.
- While a report revision is open, the auditor's edits to a visible observation show to the client at once; the issued PDF keeps the old text. Needs stored copies.
- Safety score counts per calendar year, while each periodic row counts only the current period.
- A re-upload overwrites the original evidence file, and corrected files are stored with full server paths that appear in download links.
- A refused re-upload still leaves its file on the server.
- A file saved from the viewer tab gets a random name.
- Re-upload cards show the raw type "COMPLIANCE_EVIDENCE"; at 375px the Ask StatCo button partly covers "Not Applicable".
- The 390px audit preview browser test times out when the whole suite runs; it passes alone.
