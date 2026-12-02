---
name: Product-rate pooled department payroll
description: pay_mode 'product_rate_pooled' rule and rollout ordering
---
A department role with pay_mode 'product_rate_pooled' is paid Σ(units × each product's own products.rate) for the line's day, split equally among the role's members; whoever enters the batch gets nothing unless they are a member. Used by the Reja ip department.
**Why:** owner rule (2026-12-02): Reja ip pay = sum of per-product rates ÷ number of workers.
**How to apply:** any new pay_mode must change bot close_day, API close-day AND API day-status together. Older code treats unknown pay modes as pooled × role rate (0), so attach products to such a line only after the bot and API carrying the new mode are live.
