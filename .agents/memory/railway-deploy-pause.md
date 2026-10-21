---
name: Railway deploy pause & bot env vars
description: Railway can pause deploys on Free/Hobby; bot env vars live per Railway service, not in Replit Secrets.
---
- Agent (distribution) bot runs in Railway project "cooperative-spontaneity" service "web" (root /artifacts/distribution-bot); factory bot + API live in "sunny-expression".
- Replit Secrets are NOT seen by Railway bots. A missing var there (e.g. warehouse recipient chat IDs) makes features silently refuse (popup-only alert).
- setVariables can report skippedDeploys:false yet create no deployment; redeploy may answer "Deploys have been paused temporarily" (Railway limits Free/Hobby during high load). The var stays saved and applies on the next successful deploy.
**Why:** 2026-10-21 day-end list button did nothing; recipient var absent on Railway, redeploy blocked by pause.
**How to apply:** after setting Railway vars, confirm a new deployment ID actually appears; if paused, tell the user and retry later.
- The configured recipient ID is the admin (Elyorbek); the omborchi (MURODOV) has never /start-ed the agent bot, so the bot cannot message him until he does.
