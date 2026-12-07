---
name: Hovli (container yard) page
description: Decisions for the dashboard /hovli yard scene and product images storage.
---
- Layout comes from the owner (2026-12-07): back row C-17..C-01 left→right, C-18/19/20 stacked on C-03/02/01; front row from C-01 rightwards C-21, Ayvon 3, C-22, Ayvon 2, C-23, Ayvon 1. C-24..C-27 + Ayvon 4 unplaced (chips under scene) until owner gives positions.
- Owner brief: all containers green, bright blue daytime sky; do NOT use the night CCTV photo.
- Product images live in API-only `product_images` table (no Drizzle/bot mirror) + Replit App Storage; serving route is unauthenticated (img tags can't send Bearer).
**Why:** avoids 3-way schema drift; object storage sidecar works only on Replit, so image upload doesn't work on the Railway API.
**How to apply:** any test that mounts ombor routes must create `product_images` and give test `products` an `id` column, else items query 500s (Express HTML error → JSON parse failures).
