---
name: Railway Telegram poller deploys
description: Why Telegram long-polling workers on Railway must not overlap during deployments
---

Set `overlapSeconds` to `0` for Railway services that run Telegram long polling.

**Why:** A rolling deploy can briefly run the old and new containers with the same bot token. The second `getUpdates` poller conflicts after roughly one read-timeout window, making an otherwise healthy deployment fail.

**How to apply:** Keep zero overlap in every Railway config that can control the bot service. After each deploy, wait beyond the Telegram read timeout before treating the worker as stable.