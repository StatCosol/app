# Isolated PostgreSQL restore drill

This workflow verifies a point-in-time database restore without changing production firewall rules, writing production data, or starting the application and its scheduled jobs. It is only one part of the quarterly recovery exercise.

## Before dispatch

1. Have the infrastructure owner approve temporary restore costs and an existing, separate recovery resource group in the production subscription. The group must carry `statcompy-dr=approved`; the production group is rejected. The workflow does not create a resource group.
2. Confirm the workflow identity can read the source server and its existing database credential, restore into the recovery group, tag the new server, manage its firewall and delete it. Do not grant production firewall write access for this drill.
3. Confirm the restored server can be reached by the runner without changing production networking. A private-only source needs a separately approved recovery network/runner; this workflow does not create one.
4. Select a restore point within the actual retained window. Use 1440 minutes for the policy's previous-day drill, or record why a different point was selected.
5. Review and merge the workflow change through normal release controls. Dispatch only after the recovery target is approved, with the explicit confirmation enabled.

## What runs

The workflow derives a unique server name from the run ID and attempt, rejects pre-existing targets, restores using the full source resource ID into the recovery group, and records a run ownership tag. Only that target receives a temporary runner-IP firewall rule. The restored credential stays in the validation process environment and is masked; it is not included in artifacts.

Validation uses PostgreSQL 16, certificate/hostname verification, and a single `REPEATABLE READ READ ONLY` transaction. It reads schema and aggregate counts from the restored database and fails when critical tables cannot be queried or users/clients are unexpectedly empty. It does not query production table counts: a historical snapshot is expected to differ from a changing live database. These checks do not establish byte equality or zero data loss.

An always-run cleanup step checks the exact target identity and ownership tag before deleting it, then verifies its absence. A restore that fails before tagging may leave an unowned partial resource. Cleanup deliberately refuses to delete it and fails visibly; an operator must inspect the unique target recorded in the plan. Runner/job termination can also prevent cleanup. Inspect the recovery group after any cancelled, timed-out or failed drill.

## Evidence and remaining work

The artifact contains the restore point, target identity, start/ready timestamps, aggregate read results and cleanup outcome. Archive it in the approved evidence store for three years; the GitHub artifact expires after 90 days. Do not upload database dumps, rows, credentials or application logs.

A passing run covers only restored-database readability and verified teardown. Complete these separately before marking the quarterly exercise complete:

- Application startup and read-only login in a recovery environment with schedulers, outbound email, queues, device connectors and other integrations isolated. The old full-app container boot was removed because disabling mail alone does not isolate those effects.
- File-share/dump restore and reconciliation to the chosen database snapshot.
- Document recovery duration and observed recovery point against the policy objectives; do not infer RPO from row-count equality.
- Region-loss recovery. The production server inspected on 30 November 2026 had geo-redundant backup disabled; same-region PITR does not prove the policy's cross-region restore path.

No live restore was run when preparing this workflow change. The local regression command is `node --test scripts/dr-restore-guard.test.cjs` from the repository root.

References: [Azure cross-resource-group restore](https://learn.microsoft.com/en-us/cli/azure/postgres/flexible-server#az-postgres-flexible-server-restore), [PostgreSQL 16 connection/TLS settings](https://www.postgresql.org/docs/16/libpq-connect.html), and [backup policy](../policies/BACKUP_AND_DR_POLICY.md).
