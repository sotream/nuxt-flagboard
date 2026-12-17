# 0015. Scheduled flag changes: a table and a timer in the API

- Status: accepted
- Date: 2026-12-17

## Context

Admins want to turn a flag on or off, or change a rollout, in one environment at a set time, and to cancel before it
happens. [ADR 0011](0011-single-instance.md) says one API process keeps its caches and counters in memory, so a plan
kept in memory would vanish on a restart. The audit log must stay tamper-evident ([ADR 0005](0005-audit-log-design.md)).

## Decision

- **The plan lives in PostgreSQL**, in `scheduled_changes`: environment, `runAt`, the fields to set (`enabled`,
  `rolloutPercentage`), a status (`pending`, `applied`, `cancelled`, `failed`), who asked and why a change failed. Rows
  end in a status and are never deleted; the application role has no `DELETE` on the table.
- **A timer in the API looks for due rows** every `SCHEDULER_INTERVAL_SECONDS` (15). Due means `run_at <= now()` on
  the database clock. Each row runs in its own transaction and is taken with `FOR UPDATE SKIP LOCKED`, so a change
  fires once even if two passes (or, one day, two instances) overlap. The timer is the only in-memory part and holds
  no state: after a restart, changes that came due meanwhile run on the first pass. A change therefore runs **at or
  after** its time, up to one interval late.
- **It goes through the normal write path** (`FlagEnvironmentsService.writeChange`): the revision-checked update, the
  audit row and the change bus, so snapshots and live streams refresh as for any edit. The scheduler locks the state
  row, so a person editing at that moment waits and then gets the usual `409`. It uses the _current_ revision: a
  schedule means "at that time, whatever the revision".
- **It never overrides the kill switch.** A due change for an environment with the kill switch on, or for an archived
  flag, ends as `failed` with a reason. It is not retried.
- **Audit.** `flag.change.scheduled` and `flag.change.cancelled` are written by the admin in the same transaction as
  the row. When a change fires, the usual `flag.environment.updated` is written by the fixed actor `scheduler@system`,
  with `scheduledChangeId` and `scheduledBy` (the person who asked) in `after`. A failed change writes
  `flag.change.failed`. Nothing edits or deletes an audit row: cancelling adds a row.
- **Bounds.** `runAt` must be 1 minute to 1 year ahead and carry a UTC offset; at most 20 pending changes per
  environment; only `enabled` and `rolloutPercentage` can be scheduled (not rules, not the kill switch).
- Reading the schedule is open to every signed-in user; creating and cancelling need the admin role.

## Consequences

- A restart loses nothing. The cost is a query every 15 seconds that an index on pending rows keeps cheap.
- With a second API instance the schedules would still fire exactly once, but the caches and streams stay wrong in
  the ways ADR 0011 lists. The seam to replace is the same one.
- A change that asks for what is already set is marked `applied` without a new revision or audit row; the schedule row
  is the only trace.
- The 20-change cap is checked with a count before the insert, so a race can overshoot it by a request or two.
- Recurring schedules, approvals and scheduling rules are not part of this decision.
