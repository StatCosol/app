# Reminder recovery and Admin health

## Problem and correction

The live reminder history on 29 November recorded partial task, filing and NC reminder runs. Read-only container logs confirmed PostgreSQL rejected current message inserts because the legacy `notification_messages.thread_id` column was still NOT NULL. The March reconciliation had added `notification_id` but retained the legacy requirement. Time Office follow-ups hit the same constraint.

The new deployment migration permits the current notification parent or the legacy thread parent. Both foreign keys and every existing row remain intact; no IDs are copied between unrelated parent tables. A parent-presence check protects new and updated rows. It is NOT VALID to avoid scanning or changing legacy records during deployment. A five-second lock timeout fails deployment safely if the short metadata lock cannot be obtained.

Admin's failed-job count previously read only `background_jobs`. It now also counts FAILED/PARTIAL automation executions and FAILED durable audit follow-ups in the last 24 hours. It counts runs, not failed items or recipients. Unavailable health queries return null values and a visible unavailable message, rather than a misleading zero.

## Delivery policy and data boundaries

- No reminder job, retry, approval, notification send or production migration was invoked during preparation.
- No payroll, balance, attendance or FaceDesk data changes are included.
- The existing recipient/day digest uniqueness and 10:30 AM IST delivery schedule are unchanged. SMTP uncertainty continues to block automatic resend.
- The compatibility migration can restore normal scheduled message writes after deployment, including Time Office follow-ups. It does not replay missed messages or trigger a catch-up job itself.
- Historical failed runs remain visible for their 24-hour reporting window after the fix; a nonzero count immediately after deployment is expected.

## Verification

- Backend production build and full unit suite passed: 384 suites, 3,925 tests; one existing suite/test skipped. Targeted backend lint and module-wiring check passed.
- Frontend production build and six rendered Chromium tests passed. The build retains existing Sass/template warnings and a non-blocking initial-bundle size warning.
- All three disposable PostgreSQL regressions passed: reminder recovery/health, automation deduplication and daily notification digests.
- Unit tests cover aggregate job health, absent optional stores and unavailable database responses.
- Disposable PostgreSQL tests reproduce the old-schema failure before the migration; prove idempotence, preservation of historical messages, both foreign keys, rejection of orphan messages and compatibility with fresh schemas; and execute the real dashboard count queries.
- The existing automation delivery database regression now includes the legacy thread constraint. Concurrent reminders, cross-job filing deduplication, NC/schedule reminders and failed-transaction rollback/retry are exercised with the real service.
- Daily digest regression covers 130 tasks, duplicate enqueue, concurrent senders, complete summary rendering, private recipients, IST cutoff, restart/catch-up and uncertain-send protection. All email transport is fake.
- Rendered Admin tests cover 390, 768 and 1440 px, real zero, positive counts and unavailable/missing health responses.

## Deployment verification

Apply through the normal migration/release gate. Confirm the migration receipt and healthy startup, inspect the Admin count against current failed/partial runs, and observe the next normally scheduled reminder/digest run. Do not blindly retry historical jobs or send test messages to actual recipients. Confirm recipient/day uniqueness and provider delivery evidence separately from in-app notification persistence.
