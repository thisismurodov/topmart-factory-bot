---
name: Single sale writer
description: Why sales and debt payments have one server writer, and the release/retry rules that follow.
---
Bot and Mini App sales and debt payments are written by one server-side writer. The bot never writes these tables itself; the only exception is the bot production C-03 credit (production_credit.py).
**Why:** the owner required one write path with parity tests, as for kirim/chiqim. The two writers had already drifted on currency mixing, stock checks and retries.
**How to apply:** release the bot and the API together. A timeout or 5xx makes the outcome unknown. Freeze the payload and key (no edit, cancel or new key) until a same-key retry gets a definite answer.
- Rejection of a *retry* is not resolution of the *original*. 401/403/429/503 come from middleware before the writer's idempotency lookup, so they keep the operation unresolved.
- Only 400/404/409/422 (and status 0, meaning never sent) prove nothing was written.
- Keep unknown-outcome operations outside component state (localStorage, or per-sale entries in bot user_data), so that one sale's pending entry never overwrites another's.

## Top Mart via the sale writer (2026-11-29, owner approved)
The Mini App's sale writer accepts the configured Top Mart customer as a nasiya-only sale. Each line moves stock with a ledger TRANSFER from the source location into C-03; it does not use OUT. The sale also records topmart_warehouse_id.
**Why:** an OUT would make the stock vanish, because C-03 would never receive it.
**How to apply:** this is the ledger's only C-03 exception (`topmartSaleId`). Ordinary moves into or out of C-03 stay RESTRICTED_LOCATION.

## Roles (2026-11-30, owner request)
In the Mini App, both admin and omborchi may record sales and debt payments. Through the bot API path (`/ombor-bot/sales`), only admin may.
**Why:** the owner wanted the omborchi to do everything the superadmin does in the Mini App.
