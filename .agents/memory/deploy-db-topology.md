---
name: Deploy DB topology (Replit + Railway)
description: How the Replit deployment, dev, and Railway databases relate, and why publish-time migrations are harmless.
---

# Deployment database topology

The app runs in three places that resolve their database differently:

- **Runtime connection** (`lib/db/src/index.ts`) uses `RAILWAY_DATABASE_URL || DATABASE_URL`. `RAILWAY_DATABASE_URL` is a **global secret** (present in dev AND Replit production), so both the dev API and the Replit deployment connect to **Railway** — the real data + the real admin account live there.
- **Railway services** (bot + api) don't set `RAILWAY_DATABASE_URL`; they fall back to Railway's injected `DATABASE_URL`. Same Railway DB. Correct everywhere.
- **`drizzle.config.ts` intentionally stays on `DATABASE_URL`** (the Replit-managed Helium DB, which is near-empty/unused). So Replit publish-time migrations (incl. any scary `truncate ... cascade`) hit that empty Replit DB, **never Railway**.

**Why:** This split is the safety property. Pointing `drizzle.config` at Railway would let `drizzle-kit push` DROP bot-only columns/tables not in the Drizzle schema (e.g. `customers.deleted_at`, `sales.currency/payment_type/paid_amount/debt_amount`, and tables like `salary_payments`, `inventory`, `sale_*`). Keep migrations off Railway.

**How to apply:** During Replit publish, the DB-migration step is harmless — it only edits the empty Replit DB. Don't repoint `drizzle.config` at Railway "to fix" the migration warning. If schema sync to Railway is ever truly needed, model the bot-only columns/tables in Drizzle first, or use `tablesFilter`, and review the SQL for DROP/TRUNCATE before applying.

## Factory bot HTTP target

The user explicitly authorized moving the factory/warehouse bot from the Replit published API to the Railway API on 2026-10-17. Treat Railway as the intended upstream, but verify the actual target before diagnosing credentials or releasing changes.

**Why:** Replit and Railway API releases are separate; updating Railway alone previously left the bot calling old Replit code. The user chose one Railway release path for the bot and its API.

**How to apply:** Verify both warehouse-key and dedicated vehicle-key authenticated read requests before switching an upstream. A passing health check or external-product request does not prove vehicle handoff access. The Railway API can reference the existing warehouse bot's dedicated vehicle credential internally; do not copy or expose secret values, and do not rotate the bot token to fix an API-key mismatch.

## Distribution bot Railway topology
- The distribution bot deploys in a SEPARATE Railway project from the central Postgres (which lives in the factory-bot project). The distribution project's own Postgres is a decoy — pointing the bot at it silently yields an empty fresh schema (init_db is idempotent, no errors, bot "works" but sees no data).
- Cross-project DB access needs the central Postgres `DATABASE_PUBLIC_URL` (proxy host), set as `RAILWAY_DATABASE_URL` on the bot service — that env name also switches the bot's psycopg2 layer to sslmode=require.
- To verify which DB a deployed bot is actually on: check `pg_stat_activity` on the central DB — the bot's ThreadedConnectionPool keeps ≥1 idle connection; absence means it's connected elsewhere.

## Backups / ops
- Railway native volume restore must not be treated as an isolated test restore: official documentation checked 2026-10-19 restricts it to the same project/environment and stages a volume swap followed by redeploy. **Why:** even starting Restore can alter the production environment's staged configuration. **How to apply:** require a separately approved, proven isolation mechanism before any recovery rehearsal; volume presence or a backup listing alone is not recovery evidence. Reference: https://docs.railway.com/volumes/backups.
- Railway runs Postgres **server 18**; the sandbox `pg_dump` is **16** → `pg_dump` aborts with "server version mismatch". For ad-hoc backups before destructive ops, dump via `psql "$RAILWAY_DATABASE_URL" -c "\copy (SELECT * FROM <t>) TO '<file>.csv' CSV HEADER"` (works across versions). Railway is external — Replit checkpoints do NOT cover it, so back up Railway data yourself before any TRUNCATE/DELETE.
- Transactional vs config split (for "reset to real data" requests): transactional = `batches`, `salary_entries`, `salary_payments`, `daily_payroll_runs`, `inventory`, `stock_movements` (+ zero `raw_materials.current_stock`). Config to PRESERVE = `workers`, `products`, `production_lines`, `line_role_config`, `production_line_workers`, `warehouses`, `raw_materials` defs, `product_materials` (BOM), price tiers, `customers`, all `sale*`. `inventory`/`stock_movements` are finished-goods only; raw stock lives in `raw_materials.current_stock`.

## Login facts
- Production URL: `factory-bot-manager.replit.app` (autoscale). The real admin account lives on Railway; token-based login verified working against prod (do NOT store the actual credentials here).
- `admin` user is a **stale artifact in the Replit dev DB only** (old seed); it does not exist on Railway. Seeing `admin` when querying `DATABASE_URL` directly does NOT mean the app uses that DB.
- Autoscale cold starts / restarts emit transient 5xx (e.g. `healthcheck ... 500`) and can make a login attempt fail momentarily; the dashboard now retries these (login.tsx + layout.tsx useGetMe) and only logs out on a true 401. Retry after the instance is warm before assuming a real auth bug.

## tsx-watch auto-applies initializer DDL to the live DB (2026-08-15)
The dev API server (tsx watch) re-runs initDb against RAILWAY_DATABASE_URL on every file save — any DDL added to bot init_db / API initDb hits the LIVE database within seconds; there is no staging gap.
**Why:** during P2 prep, approval-gated DDL almost entered the boot path — it would have executed before the owner's GO.
**How to apply:** unapproved/gated DDL lives in standalone manual SQL scripts (scripts/sql/) executed explicitly; initializers only ever contain already-approved, idempotent schema.

## PG18 client for Railway dumps (2026-08-17)
Railway Postgres is now v18.x; the workspace pg_dump is 16 and refuses newer servers ("server version mismatch"). Working path: `nix-shell -I nixpkgs=channel:nixos-unstable -p postgresql_18 --run 'pg_dump "$RAILWAY_DATABASE_URL" ...'` — the default pinned nixpkgs channel has NO postgresql_18 attribute.
**Why:** every write-GO on the reset plan requires a fresh pre-write dump; a wrong-major client fails only at run time.
**How to apply:** verify dumps with `gzip -t` + per-table COPY row counts vs live DB; store under `backups/` (gitignored — prod dumps must never enter git history) with date-stamped names.

**Dev API restart = prod schema write.** The workspace API workflow runs initDb against RAILWAY_DATABASE_URL (prod). Any new CREATE TABLE/seed in init-db.ts lands in prod the moment the dev API restarts (happened 2026-12-03 with label_brands — additive, disclosed).
**How to apply:** before restarting the dev API with new init-db DDL, tell the user / get GO, or keep DDL additive-only and disclose.
