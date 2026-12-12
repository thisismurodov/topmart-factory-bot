import type { Pool } from "pg";
import type { YardZone } from "@workspace/api-zod";
import { inventorySourceVia } from "./stockSource";

// Same date and attribution as payroll/day-status. A session may have several product rows.
const todayBatches = `FROM batches b
  WHERE COALESCE(b.production_line_id,(
    SELECT min(p.line_id) FROM products p WHERE p.name=b.product HAVING count(*)=1
  ))=$1
    AND (b.created_at AT TIME ZONE 'Asia/Tashkent')::date=$2::date`;

export async function readYardZone(
  pool: Pool,
  zone: string,
  userId: number,
): Promise<YardZone> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const {
      rows: [meta],
    } = await db.query(
      `SELECT EXISTS(SELECT 1 FROM admin_users WHERE id=$1 AND role='admin') AS admin,
    (now() AT TIME ZONE 'Asia/Tashkent')::date::text AS day, l.name,l.id AS "lineId"
    FROM (SELECT $2::text zone) z LEFT JOIN yard_zone_bindings y USING(zone) LEFT JOIN production_lines l ON l.id=y.line_id`,
      [userId, zone],
    );
    const data: YardZone = {
      ...meta,
      lines: [],
      employees: [],
      products: [],
      batches: [],
      pay: [],
      balances: [],
      hasWarehouse: false,
    };
    if (data.admin)
      data.lines = (
        await db.query(
          `SELECT id,name FROM production_lines WHERE NOT EXISTS
    (SELECT 1 FROM yard_zone_bindings WHERE line_id=production_lines.id AND zone<>$1) ORDER BY name`,
          [zone],
        )
      ).rows;
    const id = data.lineId;
    if (id !== null) {
      data.employees = (
        await db.query(
          `SELECT w.worker_name AS worker,COALESCE(NULLIF(r.label,''),w.role) AS role
    FROM production_line_workers w LEFT JOIN line_role_config r ON r.line_id=w.line_id AND r.role_key=w.role
    WHERE w.line_id=$1 ORDER BY worker,role`,
          [id],
        )
      ).rows;
      data.products = (
        await db.query(
          `SELECT name,COALESCE(unit_type,'—') AS unit FROM products WHERE line_id=$1 AND active AND in_production ORDER BY name`,
          [id],
        )
      ).rows;
      data.batches = (
        await db.query(
          `SELECT b.batch_code AS code,b.worker,b.product,b.weight_kg::float8 AS kg,b.quantity::float8 AS qty,
    to_char(b.created_at AT TIME ZONE 'Asia/Tashkent','HH24:MI') AS clock ${todayBatches} ORDER BY b.created_at DESC,b.id DESC`,
          [id, data.day],
        )
      ).rows;
      // Only booked amounts, never project pooled pay before daily close. Do not include payments.
      if (data.admin)
        data.pay = (
          await db.query(
            `SELECT worker,sum(amount)::float8 AS amount FROM (
      SELECT b.worker,b.earnings AS amount ${todayBatches} AND (b.earnings<>0 OR b.payroll_method='PRODUCT_RATE')
      UNION ALL SELECT worker,amount FROM salary_entries WHERE line_id=$1 AND work_date=$2::date AND source_type IN ('daily_shared','batch')
    ) earned GROUP BY worker ORDER BY worker`,
            [id, data.day],
          )
        ).rows;
      const wh = await db.query(
        `SELECT id FROM warehouses WHERE production_line_id=$1 AND location_type='department'`,
        [id],
      );
      data.hasWarehouse = wh.rows.length > 0;
      if (data.hasWarehouse) {
        const { inv } = await inventorySourceVia(db);
        data.balances = (
          await db.query(
            `SELECT i.product AS name,coalesce(p.unit_type,'—') AS unit,coalesce(i.weight_kg,0)::float8 AS kg,coalesce(i.quantity,0)::float8 AS qty
     FROM ${inv} i LEFT JOIN products p ON p.id=i.product_id WHERE i.warehouse_id=ANY($1::int[]) AND (i.quantity>0 OR i.weight_kg>0) ORDER BY i.product`,
            [wh.rows.map((w) => w.id)],
          )
        ).rows;
      }
    }
    await db.query("COMMIT");
    return data;
  } catch (err) {
    await db.query("ROLLBACK");
    throw err;
  } finally {
    db.release();
  }
}
