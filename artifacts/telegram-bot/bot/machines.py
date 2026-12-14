"""QR identifies equipment, never the operator or their permissions."""
import re


def options(cur, operator_id, token):
    cur.execute('SELECT role,worker_name FROM user_roles WHERE chat_id=%s FOR SHARE', (operator_id,))
    user = cur.fetchone()
    if not user or user['role'] not in ('admin', 'packer', 'worker'):
        raise ValueError('Partiya kiritishga ruxsat yo‘q.')
    cur.execute('''SELECT m.*,l.name FROM production_machines m JOIN production_lines l ON l.id=m.line_id
                   WHERE m.token=%s AND m.active FOR SHARE OF m,l''', (token,))
    machine = cur.fetchone()
    if not machine:
        raise ValueError('Stanok topilmadi yoki faol emas.')
    line = machine['line_id']
    cur.execute('SELECT zone FROM yard_zone_bindings WHERE line_id=%s AND zone=%s FOR SHARE', (line, machine['zone']))
    zone = (cur.fetchone() or {}).get('zone')
    if not zone or not re.fullmatch(r'B\d+-\d+-\d+', zone):
        raise ValueError('Admin avval 3D hovlida bo‘limni biriktirsin.')
    machine.update(zone=zone, operator=user['worker_name'])
    cur.execute('SELECT role_key,pay_mode FROM line_role_config WHERE line_id=%s FOR SHARE', (line,))
    personal = {r['role_key'] for r in cur.fetchall() if r['pay_mode'] in ('individual', 'product_rate_individual')}
    cur.execute('''SELECT w.name,l.role FROM production_line_workers l JOIN workers w ON l.worker_name=w.name
                   WHERE l.line_id=%s AND w.role='worker' FOR SHARE''', (line,))
    workers = {r['name'] for r in cur.fetchall() if not personal or r['role'] in personal}
    if user['role'] == 'worker':
        workers &= {user['worker_name']}
    restricted = set()
    if user['role'] == 'packer':
        cur.execute('SELECT worker_name FROM packer_assignments WHERE packer_chat_id=%s FOR SHARE', (operator_id,))
        workers &= {r['worker_name'] for r in cur.fetchall()} | {user['worker_name']}
        cur.execute('SELECT product_name FROM packer_product_assignments WHERE packer_name=%s FOR SHARE', (user['worker_name'],))
        restricted = {r['product_name'] for r in cur.fetchall()}
    if not workers:
        raise ValueError('Bu bo‘limda sizga ruxsat berilgan ishlab chiqaruvchi yo‘q.')
    # Existing batch flow resolves by name: never offer ambiguous identities.
    cur.execute('''SELECT p.id,p.name,p.payroll_method,p.rate_type,p.rate FROM products p
        WHERE p.line_id=%s AND p.active AND p.in_production AND NOT EXISTS
        (SELECT 1 FROM products q WHERE q.name=p.name AND q.id<>p.id) ORDER BY p.name FOR SHARE''', (line,))
    products = {r['name']: (r['id'],r['payroll_method'],r['rate_type'],str(r['rate']))
                for r in cur.fetchall() if not restricted or r['name'] in restricted}
    if not products:
        raise ValueError('Bo‘limda siz uchun faol mahsulot yo‘q.')
    return machine, products, sorted(workers)


def validate_scan(cur, operator_id, scan, line_id, worker=None, items=None):
    machine, products, workers = options(cur, operator_id, scan['token'])
    if (machine['line_id'] != line_id or machine['revision'] != scan['revision'] or
            machine['zone'] != scan['zone'] or operator_id != scan['actor'] or
            (worker is not None and worker not in workers)):
        raise ValueError('Stanok yoki ruxsat o‘zgardi. QR kodni qayta o‘qing.')
    for it in items or []:
        info = products.get(it['product'])
        if (not info or list(info) != list(scan['products'].get(it['product'], [])) or
                it.get('payroll_method', info[1]) != info[1]):
            raise ValueError('Mahsulot yoki tarif o‘zgardi. QR kodni qayta o‘qing.')
    return machine
