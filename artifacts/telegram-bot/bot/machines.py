"""QR identifies equipment, never the operator or their permissions."""
import re


def options(cur, operator_id, token, manual_names=None):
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
        WHERE (p.line_id=%s OR (p.line_id IS NULL AND p.name=ANY(%s::text[]))) AND p.active AND p.in_production AND NOT EXISTS
        (SELECT 1 FROM products q WHERE q.name=p.name AND q.id<>p.id) ORDER BY p.name FOR SHARE''', (line, manual_names or []))
    products = {r['name']: (r['id'],r['payroll_method'],r['rate_type'],str(r['rate']))
                for r in cur.fetchall() if not restricted or r['name'] in restricted}
    if not products:
        raise ValueError('Bo‘limda siz uchun faol mahsulot yo‘q.')
    return machine, products, sorted(workers)


def validate_scan(cur, operator_id, scan, line_id, worker=None, items=None):
    manual = scan.get('manual_line')
    names = [it['product'] for it in items or []] if manual else None
    machine, products, workers = options(cur, operator_id, scan['token'], names)
    if manual and line_id is None:
        line_id = manual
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


def batch_machines(cur, worker, items, line_id):
    """Use the same department precedence as create_batch_session, without changing payroll."""
    from .database import _producer_line_id
    from .production_ledger import resolve_product_id
    fallback = line_id or _producer_line_id(cur, worker)
    lines = set()
    for item in items:
        pid = resolve_product_id(cur, item['product'])
        cur.execute('SELECT line_id FROM products WHERE id=%s', (pid,))
        line = (cur.fetchone() or {}).get('line_id') or fallback
        if not line or (line_id and line_id != line):
            raise ValueError('Mahsulot bo‘limi aniqlanmadi yoki mos emas. Bo‘lim orqali qayta kiriting.')
        lines.add(line)
    if len(lines) != 1:
        raise ValueError('Har bir bo‘lim uchun alohida partiya kiriting.')
    line = lines.pop()
    cur.execute('''SELECT id,token,revision,zone,number,kind,active FROM production_machines
                   WHERE line_id=%s ORDER BY number''', (line,))
    rows = cur.fetchall()
    active = [m for m in rows if m['active']]
    if rows and not active:
        raise ValueError('Bo‘limda faol uskuna yo‘q. Adminga murojaat qiling.')
    return line, active


def machine_title(m):
    building, floor, _ = m['zone'].split('-')
    return f"{building} · {floor}-qavat · {m['name']}\n{m['kind']} №{m['number']:02d}"


def manual_scan(cur, actor, line, selected, worker, items, start):
    names = [it['product'] for it in items]
    machine, products, workers = options(cur, actor, selected['token'], names)
    if (worker not in workers or machine['line_id'] != line or
            any(machine[k] != selected[k] for k in ('id', 'revision', 'zone')) or
            any(name not in products for name in names)):
        raise ValueError('Uskuna, mahsulot yoki ishchi bo‘limga mos emas. Qayta tanlang.')
    return dict(token=selected['token'], revision=machine['revision'], zone=machine['zone'],
                actor=actor, products=products, title=machine_title(machine), start=start,
                manual_line=line)
