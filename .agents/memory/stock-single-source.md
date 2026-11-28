---
name: Post-cutover single stock source
description: After 99_complete every stock reader uses stock_by_location; dashboard warehouse writes are Telegram-only.
---
After migration `99_complete`, all stock readers (API, bot, dashboard) read `stock_by_location` (location × catalog ID), never `inventory` by name; dashboard warehouse writers return 409 `WAREHOUSE_WRITES_TELEGRAM_ONLY`. Before cutover, legacy behaviour must stay identical.
**Why:** alias/legacy-name rows made a second inventory row or credited the wrong product; owner said warehouse moves stay in Telegram for now ("web bot keyinchalik").
**How to apply:** new readers use the stockSource helpers (pass the transaction client in READ ONLY libs); new inventory writers must go through the bot ledger writer, and the static test lists the allowed writer files. Department locations receive stock only via production orders. Chiqim purposes come from product_kind, falling back to flags when kind is NULL (most products).
