/**
 * One remaining-weight rule for returns and diagnostics.
 * c = claim, p = canonical product. PostgreSQL NUMERIC avoids JS float drift.
 * For kg claims remaining_quantity is a package-presence marker, not kg.
 * Sale allocations are append-only; never infer kg from a package count.
 */
export const CLAIM_REMAINING_WEIGHT_SQL = `
CASE WHEN p.unit_type='kg' THEN
  COALESCE(c.corrected_total_weight_kg,c.unit_weight_kg*c.pieces_in_label)
  - COALESCE((SELECT SUM(a.allocated_weight_kg)
      FROM distribution.vehicle_sale_allocations a WHERE a.label_claim_id=c.id),0)
WHEN c.corrected_total_weight_kg IS NOT NULL THEN
  ROUND(c.corrected_total_weight_kg*c.remaining_quantity/NULLIF(c.pieces_in_label,0),4)
ELSE c.unit_weight_kg*c.remaining_quantity END`;
