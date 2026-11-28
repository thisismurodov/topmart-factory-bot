---
name: Unified-catalog cutover executed on prod
description: The 2026-11-28 production cutover (freeze → reset → migration → release) is DONE; never re-run it; where the backups are and what it took
---
Production cutover executed 2026-11-28 with owner GO ("Hozir boshla"): 09:35–10:32 UTC write freeze, full_reset committed (169 rows/19 locations zeroed, 37 archived), migration_runs reached 99_complete, acceptance 7/7 (5 = smoke). Stock now only in C-18/C-19/C-20 plus untouched C-03 and DM-001.

**Why:** owner asked to enter their counted names as given, with no comparison against old names.

**How to apply:**
- Never re-run full_reset/migrate on prod; both are journaled and no-op, but GO was for one run only.
- Pre-cutover backup: backups/cutover/final-20261128.dump (taken after maintenance-on). Restoring it now loses all entries made after 10:32 UTC.
- Against the remote Railway DB, full_reset takes ~12 min per run (per-row round trips) and migrate.sh ~5 min (it always pg_dumps first). Budget windows accordingly.
- cutover_tools.py is local-only by design; scripts/cutover/prod_readonly_tools.py runs only fingerprint/acceptance remotely in a read-only session.
- Railway services were pinned to release/cutover-20261128 at cutover. Later the same day (owner GO), the API (keen-energy) and factory bot moved to the pinned branch release/sales-20261128. The distribution bot ("web") stayed on the cutover branch. Always inspect each service's live source before releasing.
- 2026-11-29 (owner GO): the API (keen-energy) was moved alone to release/production-issue-20261129 to add the Mini App production-issue endpoints. The factory bot stays on release/sales-20261128; giving the API its own branch avoided restarting the bot.
