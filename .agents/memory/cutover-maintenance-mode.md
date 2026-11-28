---
name: Cutover maintenance mode
description: Durable decisions for the single-system cutover write freeze and rollback.
---

# Cutover maintenance mode

**Rule:** The write freeze lives at the DB level: a guard trigger plus a `system_mode` flag. App-level checks are only for user messaging. The flag table and the triggers are created only by cutover SQL, never by init code.
**Why:** several prod writers (Railway services, the Replit publish, dev workflows) keep running during the freeze, and old releases don't know about the flag.

**Rule:** New releases must be able to boot during the freeze. Init sessions bypass the guard through a per-session GUC on a dedicated, non-pooled connection.
**Why:** without the bypass, API and bot inits failed on the frozen DB.

**Rule:** Roll back by restoring into an empty new database and then swapping names. Never use an in-place `pg_restore --clean`.
**Why:** `--clean` leaves migration-created objects behind and drops the freeze triggers mid-restore. Because the backup is taken after the freeze, the restored DB opens already frozen.

**Rule:** A rehearsal only authorizes asking for GO when its verdict is CUTOVER-READY. INFRA-ONLY, meaning no migration yet or pending acceptance checks, is not enough.
**Why:** the completion review rejected an earlier run that reported "FAIL 0" next to a failing acceptance check.
