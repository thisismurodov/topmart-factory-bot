# Top Mart finance: startup audit and isolated integration

## Acceptance

The user accepted phase 1 as complete **for the isolated test environment only**
on 2026-10-19. Implementation, the reproducible test rig and the test evidence
below are retained in the repository. This is not production acceptance or
deployment approval. No tests were rerun for this documentation-only acceptance.
The next proposed scope is in `topmart-finance-phase2-plan.md`; coding must wait
for approval. Startup restructuring remains outside that scope.

## Safety boundary

No production API restart, production connection, deployment, production migration,
or change to production startup semantics is part of this work. The integration
rig starts from an environment allowlist, creates a disposable loopback PostgreSQL
cluster, checks its hostname, then imports application database modules.

## Startup write inventory

Entry point: `artifacts/api-server/src/index.ts`. Importing `app.ts` imports
`routes/index.ts` **before** the awaited central `initDb()`.

| Entry | Automatic effects |
|---|---|
| `routes/sales.ts: ensureSalesSchema()` at module import | Adds sales payment/Top Mart/idempotency columns and index; creates `sale_payments` and `sale_events`; fills `paid_amount=total_amount` for paid sales with a zero recorded payment. Errors are swallowed. |
| `routes/customers.ts: ensureCustomerColumns()` at module import | Adds `customers.deleted_at`; errors are swallowed. |
| `init-db.ts: initDb()` | Creates/updates printer health, admin users/sessions, product dimensions/flags/costs/tier prices, raw-material currency, packer assignments, line-role configuration, batch archive flag, audit/AI tables, sales/items/payments/events/catalog tables and checks, warehouses/inventory/movement tables and indexes, Top Mart configuration/receipt/cost objects, WIP tables, shop-location history and AI suggestion cache. |
| `initDb()` data fixes | Enables `products.in_sales` where an active distribution SKU matches; changes matching producer role configuration to individual pay mode; rebuilds existing external purchase FIFO cost allocations; inserts missing historical raw-material consumption movements from batches/BOM under advisory lock; seeds a default admin if missing. |
| `initDb()` functions/triggers | Replaces receipt immutability and external-cost functions/triggers. Cost rebuild deletes and recreates allocations; it is not a read-only validation. |
| `PRODUCTION_LABELS_SCHEMA_APPROVED=1` inside `initDb()` | Creates/updates production-label schema, indexes and immutability enforcement. Off does **not** disable other startup writes. |
| `backfillRouteBizScores()` after init | Reads sales/debt/visits and updates missing delivery-route scores/reasons. Runs asynchronously. |
| `startPrintAgentHealthMonitor()` after init | Immediate and recurring stale-printer sweep; updates health/notification state and can send Telegram notices. This is a runtime writer, not a migration. |

`lib/db/src/index.ts` prefers `RAILWAY_DATABASE_URL` over `DATABASE_URL`.
Overriding only DATABASE_URL is therefore not sufficient isolation.

The bot initializers are additional baseline setup dependencies for a fresh test
database. They are not implicitly called by the API entry point.

## Can migration be separated?

Yes, but a production change needs a separately reviewed migration plan:

1. Remove import-time migration calls and explicitly order schema preparation.
2. Use an explicit schema command (an existing `run-init-db.ts` entry already
   exists); separate the data backfills from structural DDL.
3. Start HTTP only after read-only schema compatibility checks.
4. Keep scheduled printer monitoring separate from migration orchestration.

Risks: legacy paid-sale normalization and producer payroll behavior currently
depend on startup; fresh databases depend on ordering; cost triggers must exist
before writes; missing route backfills can change planning output; printer
notifications must not accidentally stop or duplicate.

**None of this production restructuring was implemented.** It is not necessary
to prove finance integration against a disposable database.

## Actual integration rig

`artifacts/api-server/test/finance-real-api.ts`:

- Strips inherited environment except PATH/HOME/LANG/TMPDIR/NODE_PATH.
- Creates PostgreSQL on loopback; no production snapshot or credentials.
- Runs the existing warehouse-bot, distribution-bot and API schema initializers
  against that local database only.
- Seeds explicitly artificial users and sales.
- Imports the actual Express application, its actual authentication and routing.
- Serves the built dashboard and `/api` on the same isolated port (43219).
- Does not start production polling/notification workers.
- Exposes no test bypass or test route in the application's production source.

Reproduce:

```sh
PORT=43219 BASE_PATH=/dashboard/ pnpm --filter @workspace/dashboard build
pnpm --filter @workspace/scripts exec tsx ../artifacts/api-server/test/finance-real-api.ts
```

Fixture accounts are defined only in that test script. No production user is
created. Signal the rig with SIGTERM to close its server/pool and drop its
temporary PostgreSQL cluster.

## Regression evidence

The existing isolated runner was started with an empty inherited environment:

```sh
env -i PATH="$PATH" HOME="$HOME" LANG=C.UTF-8 \
 pnpm --filter @workspace/scripts exec tsx src/v1-isolated-tests.ts \
 test/topmart-sale-credit.test.ts test/field-sale-parity.test.ts \
 test/generic-inventory-vehicle-guard.integration.test.ts \
 test/inventory-v2-movement-weight.test.ts test/vehicle-handoff.test.ts \
 test/vehicle-handoff-f3-f4-upgrade.test.ts test/vehicle-daily-sales.test.ts
```

Result: **7 suites / 168 tests passed**. This covers the selected sales,
inventory protection/weight, handoff lifecycle and daily-sales regressions;
it is not a claim that every project test was run.

## Browser-to-real-API evidence

The browser used only `http://127.0.0.1:43219`, genuine username/password login,
the actual Express authentication/router and the disposable PostgreSQL database.
No request interception or mock responses were used.

| Request / case | Observed result |
|---|---|
| Admin login | HTTP 200, real session issued by test API |
| Finance 2026-10-19 to 2026-10-19 | HTTP 200; 100 UZS |
| Finance 2026-10-18 to 2026-10-18 | HTTP 200; 250 UZS |
| Finance 2026-10-18 to 2026-10-19 | HTTP 200; 350 UZS, two detail records |
| Month preset, 2026-10-01 to 2026-10-19 | HTTP 200; 350 UZS |
| Empty 2020-01-01 period | HTTP 200; recorded revenue 0, missing cost/profit still unavailable |
| Viewer login then direct finance request | HTTP 403; page denies access, finance navigation absent |
| No session | HTTP 401 |
| Temporarily renamed local `pul_olish` table | Real HTTP 503; visible error and retry; stale cards hidden |
| Restored local table, clicked retry | HTTP 200; 350 UZS restored |

The local table was restored in the error test and verified empty with no
temporary renamed table left. Formula, source and revenue details were checked.
Unknown cash, COGS and net profit were not converted to zero.

Two UI defects surfaced and were fixed: automatic retries concealed the first
failed refresh, and mobile custom-date inputs overflowed. Finance now disables
automatic retry and offers explicit retry; date fields stack on narrow screens.
Focused real-API retesting passed. At 390px viewport width, document and body
widths both measured 390px. Desktop/mobile screenshots were captured by the
browser tester. Dashboard build and TypeScript checks passed.

## Scope

No new finance calculations, registers, migrations or changes to the production
API implementation were needed for this integration step. The normal workspace
API remains unchanged; this rig is separate and disposable.
