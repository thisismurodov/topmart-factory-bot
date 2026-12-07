---
name: Hovli (container yard) page
description: Decisions for the dashboard /hovli yard scene and product images storage.
---
- Layout (owner): back row C-17..C-01 left→right, C-18/19/20 stacked on C-03/02/01; under the right-side shed left→right C-21, A-3, C-22, A-2, C-23, A-1. C-24..C-27 + Ayvon 4 unplaced (chips under scene) until owner gives positions.
- 2026-12-08: owner sent a realistic render as the true layout; scene is now that photo (src/assets/yard-photo.jpg) with pixel hotspots. In it an unnumbered narrow container sits between C-04 and C-03 (identity unknown). Earlier illustrated green/daytime SVG was replaced.
- Product images live in API-only `product_images` table (no Drizzle/bot mirror) + Replit App Storage; serving route is unauthenticated (img tags can't send Bearer).
**Why:** avoids 3-way schema drift; object storage sidecar works only on Replit, so image upload doesn't work on the Railway API.
**How to apply:** any test that mounts ombor routes must create `product_images` and give test `products` an `id` column, else items query 500s (Express HTML error → JSON parse failures).
