---
name: Vehicle test DB isolation
description: Prevents vehicle schema and lifecycle tests from accidentally selecting a runtime database.
---

Vehicle initializer, drift, fresh-database, and lifecycle tests must use an isolated loopback database admin URL, either explicitly supplied or provisioned ephemerally by the test runner. Never fall back to deployment/runtime database URLs for test provisioning.

**Why:** The Python distribution initializer gives `RAILWAY_DATABASE_URL` precedence over `DATABASE_URL`; an inherited runtime variable can silently redirect an intended local test run.

**How to apply:** Accept only a dedicated loopback vehicle-test admin URL; if absent, create a disposable local cluster. Derive child database URLs from it and remove inherited runtime DB variables before invoking the bot initializer.

The full API suite needs a locally initialized public/distribution baseline, not just an empty PostgreSQL server. It must also accept both TLS and non-TLS clients.

**Why:** Older suites clone public tables or exercise catalog propagation outside their private search path, and some explicitly request SSL. Without the baseline and local TLS, a correctly isolated run reports dozens of environment failures unrelated to the application. Never resolve those failures by returning to the live database.

**How to apply:** Initialize the disposable baseline through the real bot/API initializers, use a temporary local certificate, and remove the database, certificate, and child test credentials on teardown. Preserve deliberately historical migration fixtures rather than replacing them with the current schema.