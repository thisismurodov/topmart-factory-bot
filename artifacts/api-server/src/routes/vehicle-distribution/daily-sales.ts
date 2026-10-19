import type { PoolClient } from "pg";

export function validSalesDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

export async function readDailySales(client: PoolClient, warehouseId: number | null, date: string) {
  if (!validSalesDate(date)) throw new Error("Invalid sales date");
  if (!warehouseId) return { date, items: [], totalPieces: 0, totalKg: 0 };
  const { rows } = await client.query(
    `SELECT MAX(sm.product) AS product, lower(btrim(m.birlik)) AS unit,
       SUM(CASE WHEN lower(btrim(m.birlik))='kg' THEN sm.weight_kg ELSE sm.quantity END) AS quantity
     FROM stock_movements sm
     JOIN distribution.savdo_tafsilot t
       ON sm.reference='vehicle-sale:'||t.savdo_id||':detail:'||t.id
     JOIN distribution.savdolar s ON s.id=t.savdo_id
     JOIN distribution.mahsulotlar m ON m.id=t.mahsulot_id
     WHERE sm.from_warehouse_id=$1 AND sm.movement_type='OUT'
       AND sm.reason='vehicle_sale' AND s.status='posted'
       AND sm.created_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Tashkent')
       AND sm.created_at < (($2::date+1)::timestamp AT TIME ZONE 'Asia/Tashkent')
     GROUP BY t.mahsulot_id,lower(btrim(m.birlik)) ORDER BY product`, [warehouseId, date]);
  const items = rows.map(r => {
    if (!["kg", "dona"].includes(r.unit) || !Number.isFinite(Number(r.quantity)) || Number(r.quantity) <= 0)
      throw new Error("Invalid daily sale unit/quantity");
    return { product: String(r.product), unit: r.unit as "kg" | "dona", quantity: Number(r.quantity) };
  });
  return { date, items,
    totalPieces: items.filter(r => r.unit === "dona").reduce((s, r) => s + r.quantity, 0),
    totalKg: items.filter(r => r.unit === "kg").reduce((s, r) => s + r.quantity, 0) };
}
