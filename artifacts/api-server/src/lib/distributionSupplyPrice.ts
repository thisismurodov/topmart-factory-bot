export function resolveSupplyPrice(product: {
  in_production: boolean; default_sale_price?: unknown; topmart_supply_price?: unknown;
  cost_price?: unknown; currency_type: string;
}, receiptCost: unknown) {
  if (product.in_production) return Number(product.default_sale_price);
  if (product.topmart_supply_price != null) return Number(product.topmart_supply_price);
  // Receipt totals are UZS, not the product profile's possibly-USD currency.
  if (product.currency_type === "UZS" && receiptCost != null)
    return Math.round(Number(receiptCost) * 100) / 100;
  return Number(product.cost_price) > 0 ? Number(product.cost_price) : null;
}

export const latestPurchaseJoin = `LEFT JOIN LATERAL (
  SELECT ROUND(r.total_cost / NULLIF(
    CASE WHEN p.unit_type='kg' THEN r.total_weight_kg ELSE r.quantity END, 0), 2) AS unit_cost
  FROM distribution.topmart_external_purchase_receipts r
  WHERE r.product_id=p.id AND NOT p.in_production
  ORDER BY r.received_at DESC, r.id DESC LIMIT 1
) receipt ON TRUE`;
