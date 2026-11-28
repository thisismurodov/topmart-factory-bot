---
name: Single warehouse writer
description: Why kirim/chiqim/o'tkazish have one API writer, and the release dependency it creates for the warehouse bot.
---
Kirim/chiqim/o'tkazish have ONE server-side writer in the API; the warehouse bot reaches it over HTTP instead of writing to the database itself. The Python twin used for production issue/batches must stay rule-identical (guarded by a parity test).
**Why:** the owner required a single write path with parity tests; a database-function approach was rejected because the API deploy does not include the bot sources.
**How to apply:** change rules in both writers together. Release the bot and API together — a bot running against an older API without the bot movement route cannot record kirim/chiqim.

**Production issue (Chiqim → Ishlab chiqarish) has two writers:** the bot's Python `production_ledger` and the API's TS port used by the Ombor Mini App. The Mini App sends the reason as free text only (stored as OTHER + note), as the user chose on 2026-11-29. Keep purpose rules, the stock check (without DM-001/C-03), and validation identical in both; the static guard test lists both files as the only allowed writers.
