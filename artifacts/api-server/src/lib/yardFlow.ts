// The order and the output have independent identities. Never join them by date or weight.
export const binding = `SELECT l.id FROM production_lines l WHERE l.name='Shlanka 1' AND EXISTS (SELECT 1 FROM yard_zone_bindings y WHERE y.line_id=l.id)`;
export const flowSql = `WITH bounds AS (
 SELECT $1::date::timestamp AT TIME ZONE 'Asia/Tashkent' AS lo,
 ($2::date+1)::timestamp AT TIME ZONE 'Asia/Tashkent' AS hi
), orders AS (
 SELECT o.*,p.name raw_name FROM production_orders o
 JOIN warehouses w ON w.id=o.source_warehouse_id AND w.name='C-24'
 JOIN products p ON p.id=o.component_product_id AND p.name IN ('Polipropilen 1200 D Oq','Polipropilen 1200 D / Oq')
 JOIN products f ON f.id=o.output_product_id AND f.name IN ('Shlanka Polipropilen CF Oq (dona)','Shlanka Polipropilen CF Oq')
 WHERE o.line_id=$3 OR (o.line_id IS NULL AND o.status='CANCELLED' AND f.line_id=$3)
), numbered AS (
 SELECT b.*,row_number() OVER (PARTITION BY batch_code ORDER BY id)-1 AS idx
 FROM batches b,bounds WHERE b.created_at>=lo AND b.created_at<hi
), events AS (
 SELECT 'M'||m.id id,m.created_at ts,'issue' stage,m.product,m.weight_kg::float8 kg,nullif(i.bags,0) bags,
 nullif(m.created_by,'') person,o.id::int "orderId",NULL::int "batchId",NULL::text code,o.status,'Shlanka 1' "target",
 (SELECT CASE WHEN count(*)=1 THEN min(zone) END FROM yard_zone_bindings WHERE line_id=$3) zone
 FROM orders o JOIN production_order_issues i ON i.production_order_id=o.id AND i.component_product_id=o.component_product_id
 JOIN stock_movements m ON m.id=i.stock_movement_id AND m.production_order_id=o.id AND m.product_id=i.component_product_id
 JOIN warehouses d ON d.id=m.to_warehouse_id AND d.production_line_id=$3
 CROSS JOIN bounds WHERE o.status IN ('ISSUED','CLOSED') AND m.reason='production_issue' AND m.movement_type='TRANSFER'
 AND m.from_warehouse_id=o.source_warehouse_id AND i.source_warehouse_id=m.from_warehouse_id
 AND i.department_warehouse_id=d.id AND o.department_warehouse_id=d.id AND m.created_at>=lo AND m.created_at<hi
 UNION ALL
 SELECT 'O'||o.id,o.cancelled_at,'stop',o.raw_name,NULL,NULL,nullif(o.created_by,''),o.id,NULL,NULL,o.status,
 CASE WHEN o.line_id=$3 THEN 'Shlanka 1' END,NULL::text FROM orders o,bounds WHERE o.status='CANCELLED' AND o.cancelled_at>=lo AND o.cancelled_at<hi
 UNION ALL
 SELECT 'M'||m.id,m.created_at,'output',m.product,m.weight_kg::float8,NULL,nullif(b.worker,''),NULL,b.id,b.batch_code,'IN','C-06',b.machine_zone
 FROM numbered b JOIN stock_movements m ON m.idempotency_key='batch:'||b.batch_code||':'||b.idx||':in'
 JOIN warehouses w ON w.id=m.to_warehouse_id AND w.name='C-06'
 WHERE b.production_line_id=$3 AND b.product=m.product AND m.product IN ('Shlanka Polipropilen CF Oq (dona)','Shlanka Polipropilen CF Oq')
 AND m.created_at=b.created_at AND m.reason='production_output' AND m.movement_type='IN'
), stamped AS (SELECT *,to_char(ts AT TIME ZONE 'Asia/Tashkent','YYYY-MM-DD HH24:MI:SS.US') stamp FROM events)
SELECT * FROM stamped WHERE (stamp||':'||lpad(substr(id,2),20,'0')||left(id,1)) COLLATE "C" > $4
ORDER BY ts,substr(id,2)::bigint,left(id,1) LIMIT 250`;
export function validPeriod(start: string, end: string) {
  const day = (s: string) =>
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().startsWith(s);
  return (
    day(start) &&
    day(end) &&
    start <= end &&
    Date.parse(end) - Date.parse(start) <= 30 * 86400000
  );
}
