---
name: Single sale writer
description: Why sales and debt payments have one server writer, and the release/retry rules that follow.
---
Bot and Mini App sales and debt payments are written by one server-side writer. The bot never writes these tables itself; the only exception is the separate Top Mart credit flow.
**Why:** the owner required one write path with parity tests, as for kirim/chiqim. The two writers had already drifted on currency mixing, stock checks and retries.
**How to apply:** release the bot and the API together. A timeout or 5xx makes the outcome unknown. Freeze the payload and key (no edit, cancel or new key) until a same-key retry gets a definite answer.
- Rejection of a *retry* is not resolution of the *original*. 401/403/429/503 come from middleware before the writer's idempotency lookup, so they keep the operation unresolved.
- Only 400/404/409/422 (and status 0, meaning never sent) prove nothing was written.
- Keep unknown-outcome operations outside component state (localStorage, or per-sale entries in bot user_data), so that one sale's pending entry never overwrites another's.
