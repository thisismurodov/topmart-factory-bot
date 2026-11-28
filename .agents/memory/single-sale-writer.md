---
name: Single sale writer
description: Why sales and debt payments have one server writer, and the release/retry rules that follow.
---
Bot and Mini App sales and debt payments are written by one server-side writer. The bot never writes these tables itself; the only exception is the separate Top Mart credit flow.
**Why:** the owner required one write path with parity tests, as for kirim/chiqim. The two writers had already drifted on currency mixing, stock checks and retries.
**How to apply:** release the bot and the API together. A timeout or 5xx means the outcome is unknown, so freeze the operation (no edit, cancel or new key) until a retry with the same key returns a definite answer. Treat only 4xx/503 as definite rejects. Any client that persists an unknown-outcome operation must keep it outside component state (for example in localStorage).
