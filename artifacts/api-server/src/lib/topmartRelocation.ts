import type { PoolClient } from 'pg';

// Never infer ownership from empty stock. Check the committed relocation in the
// caller's transaction; a stale client or an incomplete configuration stays closed.
export async function factoryReleased(db: Pick<PoolClient, 'query'>): Promise<boolean> {
  const ready = await db.query(`SELECT to_regclass('distribution.topmart_config') IS NOT NULL
      AND to_regclass('audit_logs') IS NOT NULL AND to_regclass('stock_movements') IS NOT NULL AS ready`);
  if (!ready.rows[0]?.ready) return false;
  const result = await db.query(`SELECT EXISTS (
    SELECT 1 FROM distribution.topmart_config c
    JOIN warehouses dest ON dest.id=c.central_warehouse_id AND dest.name='C-08'
    JOIN warehouses old ON old.name='C-03'
    JOIN stock_movements m ON m.from_warehouse_id=old.id AND m.to_warehouse_id=dest.id
    JOIN audit_logs a ON a.table_name='topmart_relocation' AND a.record_id=m.reference AND a.action='APPLY'
    WHERE c.id=1 AND m.reference='topmart-relocation:C-03:C-08' AND m.movement_type='TRANSFER'
  ) AS released`);
  return result.rows[0]?.released === true;
}

export const protectedNames = (released: boolean) => released ? "('C-08')" : "('C-03','C-08')";
export function protectedWarehouse(name: string, released: boolean) {
  const key = name.trim().toUpperCase();
  return key === 'C-08' || (key === 'C-03' && !released);
}

// Filter by the original document date, not by the date of a later payment.
export function documentScope(kind: 'sale' | 'receipt' | 'handoff') {
  const [column, date, central] = {
    sale: ['s.topmart_warehouse_id','s.created_at','$2'],
    receipt: ['r.c03_warehouse_id','r.received_at','$1'],
    handoff: ['h.source_warehouse_id','h.stock_transferred_at','$1'],
  }[kind];
  return `(${column}=${central} OR EXISTS (SELECT 1 FROM stock_movements move
    JOIN warehouses old ON old.id=move.from_warehouse_id AND old.name='C-03'
    JOIN warehouses dest ON dest.id=move.to_warehouse_id AND dest.name='C-08'
    WHERE old.id=${column} AND dest.id=${central} AND ${date}<move.created_at
      AND move.reference='topmart-relocation:C-03:C-08' AND move.movement_type='TRANSFER'))`;
}
