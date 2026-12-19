"""Keep the old site closed until both the transfer and audit have committed."""


def factory_released(cur):
    cur.execute("""SELECT to_regclass('distribution.topmart_config') IS NOT NULL
        AND to_regclass('audit_logs') IS NOT NULL AND to_regclass('stock_movements') IS NOT NULL AS ready""")
    if not cur.fetchone()['ready']:
        return False
    cur.execute("""SELECT EXISTS (
        SELECT 1 FROM distribution.topmart_config c
        JOIN warehouses dest ON dest.id=c.central_warehouse_id AND dest.name='C-08'
        JOIN warehouses old ON old.name='C-03'
        JOIN stock_movements m ON m.from_warehouse_id=old.id AND m.to_warehouse_id=dest.id
        JOIN audit_logs a ON a.table_name='topmart_relocation' AND a.record_id=m.reference AND a.action='APPLY'
        WHERE c.id=1 AND m.reference='topmart-relocation:C-03:C-08' AND m.movement_type='TRANSFER'
    ) AS released""")
    return cur.fetchone()['released'] is True


def protected_names(cur):
    return ('C-08',) if factory_released(cur) else ('C-03', 'C-08')
