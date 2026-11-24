---
name: GitHub→Railway deploy pipeline
description: How workspace code reaches Railway; stale-lock pitfall that silently froze sync; deploy IDs vs git SHAs; owner commits directly on GitHub
---
- Deploy path: GitHub → Railway API, warehouse bot, and separate sales bot. The sales bot can be pinned to an isolated release commit; inspect live source config. Replit Publish is separate.
- Git fetch may succeed while push authentication fails. Use the installed GitHub integration's Git Data API rather than requesting or exposing a token when this happens.
  **Why:** The workspace remote allowed fetch but rejected push; the existing GitHub App connection retained write access. Verify uploaded blob hashes and the entire tree before a non-force ref update.
- **Why sync silently froze for a month:** a stale `.git/refs/remotes/origin/main.lock` (created mid-July) blocked every ref update since: `git fetch` said "reference already exists", `git push` said "another git process seems to be running". Meanwhile commits piled up locally and Railway kept building month-old code.
- **How to apply:** any "Railway runs old code" or odd fetch/push ref error → compare `git rev-parse HEAD` vs `git ls-remote origin main`, then look for stale `*.lock` under `.git/` (check mtime; delete only when no live git process). Push output may embed the PAT — pipe through `sed -E 's/ghp_[A-Za-z0-9]+/***/g'`.
- Railway deploy cards show 8-hex deployment IDs (e.g. 87305d84) that are NOT git SHAs — never hunt for them in git history; identify deployed code by stack traces or a /version endpoint instead.
- A successful manual Railway redeploy can rebuild the same old GitHub commit even after Replit Publish succeeds. Compare deployed metadata's commitHash, GitHub main, and workspace source before recommending another redeploy.
  **Why:** API/warehouse redeploys appeared current by their timestamps while both rebuilt code lacking the requested bot changes; the separate sales bot was not redeployed at all.
- For a sales-bot-only release, preserve remote main and unrelated service changes by building an audited bot-only tree on top of current remote main, then pin the sales service to it.
  **Why:** The workspace includes independent API/warehouse work; a broad push could deploy unapproved changes to those services. Pinning also means later main pushes will not automatically update the sales service.
  **How to apply:** Inspect and explicitly update the sales service's pinned source on subsequent releases. Never assume a main push or a redeploy includes new code.

The warehouse Telegram service can also be pinned to a separate release commit rather than following `main`.

**Why:** The owner authorized a warehouse-bot-only release; a push to shared main could also restart the API. A later main-based deployment could silently omit the physical-count weight calculation.

**How to apply:** Inspect the actual warehouse service source before releasing. Build on the current live release or incorporate its changes when integrating back to main. Do not reconnect to main blindly.
- Verify the warehouse bot's actual API upstream, not just deployment status. Replit and Railway host separate API instances; releasing one does not establish which one the bot calls.
  **Why:** Replit production logs contained a warehouse handoff request even while release verification had focused on Railway. Do not claim end-to-end completion without checking the actual upstream.
- The owner (Elyorbek) commits to GitHub main from outside the workspace (e.g. 04-avg savdo-bot pagination+search). ALWAYS `git fetch` and inspect `main..origin/main` before pushing; merge and preserve their commits, never force-push.
- Stale deploys also corrupt DATA, not just behavior: the month-old bot wrote kg kirims as dona (qty>0, weight 0) for kg products. After fixing a stale pipeline, audit stock_movements made during the stale window (kg-unit products with qty>0 & weight=0) and fold qty into weight_kg.

Owner merges need a full suite run: the 04-avg owner bot improvements (dokon picker `{where}` f-string) sat merged for 2 weeks before the dialect-sweep guard fired — after any fetch+merge of owner commits, run the whole api-tests suite, and teach new safe dynamic fragments to the sweep's KNOWN_SUBS (representative SQL) instead of bumping its skip cap.
