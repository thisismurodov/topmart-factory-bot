---
name: Vehicle pilot sale atomicity
description: Transaction and locking rules for exact-pilot vehicle sales.
---

NAVRUZBEK vehicle sales must run on one physical PostgreSQL connection and transaction across `distribution` and `public`; never split sale creation and stock allocation across an HTTP call.

**Why:** A network timeout between independent commits can leave a sale without stock allocation or stock allocation without a sale. F6 also needs a shared lock boundary to detect every stock change.

**How to apply:** Resolve shared-seller access server-side, lock the vehicle warehouse parent before vehicle reads, use a stable operation key and fingerprint, and atomically commit sale/debt/balance and inventory movement. Dona lines additionally allocate loaded labels and update claims/events. Posted sales stay immutable until a compensating reversal model exists.
## Dispatch identity + flow stability
Pilot routing must never key on users.name spelling — prod spells the same person differently across tables ("Navro'zbek" vs "Navruzbek"); names are display data, telegram_id matched against the active assignment chain is identity. Deactivating the assignment is the official pilot-off switch.
The pilot decision is PINNED once per sale flow and re-checked only at the final write: a mid-flow assignment change must abort with refund + explicit error, never switch writers.
**Why:** dispatch and the transactional guard must share one identity source; a DB-backed decision re-evaluated mid-flow becomes a money-corruption window (double debit or unbacked debt reduction).
**How to apply:** pilot-gated features read the pinned flow flag / shared helper — never re-compare names, never re-evaluate the route mid-flow.

## Kg and shared-stock policy
Kg sales must deduct actual DM-001 weight, never inventory pieces or package counts. Kg label-level partial-return and replenishment semantics require separate verification; do not infer they work from a successful weight deduction.
Jami tekshiruvi: deklaratsiya qilingan jami 0.001 to'rida YOTISHI va qatorlar yig'indisiga AYNAN teng bo'lishi shart. Ikkala tomonni kvantlash mumkin emas — +-0.0005 boshqa jami o'tkazib, BIGINT yumaloqlashda sarlavha/qator summalarini ajratadi (arxitektor ko'rigi topdi). Bot jami'ni round(...,3) bilan yuboradi. Bot gate: dona=butun son, kg<=3 kasr xona, nan/inf parse bosqichida rad (round(inf,3) OverflowError berar edi).
**Why:** The user explicitly requires both authorized profiles to sell from the same loaded vehicle stock, including kg goods. Earlier untracked-sale exceptions are superseded.
**How to apply:** Reject unloaded goods and insufficient kg atomically, preserve seller identity and idempotency, and never silently route a kg line around vehicle stock.

## Loaded-only catalog and write gate
Only physically loaded goods with positive vehicle stock appear for the two shared sellers. Missing/prepared-only/sold-out stock must fail at the final writer even if an old cart still contains it.
**Why:** The user explicitly requested loaded-only sales; earlier plain-row fallback rules no longer apply.
**How to apply:** Keep catalog filtering and transactional write checks aligned. Reuse the warehouse-parent lock shared with loading so concurrent agents cannot oversell.

The user clarified: “Navruzbek test va Navruzbek ... ikki agent profili. bitta odamda bitta mashinada yuradi.”
**Why:** Both profiles represent the same person using the same vehicle, not independent stock owners.
**How to apply:** Apply sales-catalog fixes to both profiles against the same vehicle balance; never duplicate stock to make a product visible.

Refreshing a sale catalog must preserve the cart's quoted prices, operation key, and existing keyboard positions; newly available goods can be appended. Sold-out selected rows remain in the cart but must not be offered for additional selection.
**Why:** Reordering indexed Telegram buttons can make an old tap select a different product; dropping or repricing selected rows can silently alter the sale total.
**How to apply:** Refresh availability when reopening the picker, retain selected line data, and leave the final atomic stock guard authoritative.

Historical inventory-only weight corrections can leave loaded claims with obsolete weights. Correct sale accounting with an explicitly approved, audited package total, not by changing immutable passports or inflating inventory.
**Why:** Leska's documented 120-piece/8-kg load retained a legacy 1-kg-per-piece claim after inventory was corrected, so valid sales failed. A rounded per-piece value also overdraws the final package.
**How to apply:** Verify source documents and prior allocations first. For an approved total, calculate partial-sale weight as the difference between rounded remaining-package balances so all pieces consume exactly the documented total. Product-name grams are not measurement authority.
