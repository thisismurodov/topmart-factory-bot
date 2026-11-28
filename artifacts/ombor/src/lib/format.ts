export function fmtNum(n: number, maxDec = 3): string {
  if (!Number.isFinite(n)) return '0';
  const f = Number(n.toFixed(maxDec));
  const neg = f < 0;
  const [i, d] = Math.abs(f).toString().split('.');
  const int = i.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0');
  return (neg ? '\u2212' : '') + int + (d ? '.' + d : '');
}

export type QtyParts = { main: string; mainUnit: string; sub?: string };

export function qtyParts(unitType: string, quantity: number, weightKg: number): QtyParts {
  if (unitType === 'kg') {
    if (!quantity) return { main: fmtNum(weightKg), mainUnit: 'kg' };
    return { main: fmtNum(quantity, 0), mainUnit: 'qop', sub: fmtNum(weightKg) + ' kg' };
  }
  return { main: fmtNum(quantity), mainUnit: 'dona', sub: weightKg > 0 ? fmtNum(weightKg) + ' kg' : undefined };
}

export function qtyText(unitType: string, quantity: number, weightKg: number): string {
  const p = qtyParts(unitType, quantity, weightKg);
  return p.main + ' ' + p.mainUnit + (p.sub ? ' \u00b7 ' + p.sub : '');
}

export const productTypeLabel: Record<string, string> = { finished: 'Tayyor', 'pre-finished': 'Yarim tayyor', raw: 'Xom ashyo' };
export const locationTypeLabel: Record<string, string> = { container: 'Konteyner', ayvon: 'Ayvon', vehicle: 'Mashina', department: "Bo'lim", general: 'Umumiy' };
export const movementLabel: Record<string, string> = { IN: 'Kirim', OUT: 'Chiqim', TRANSFER: "O'tkazish", BASELINE: "Boshlang'ich qoldiq" };

export function tashkent(iso: string, withDate = true): string {
  const d = new Date(new Date(iso).getTime() + 5 * 3600 * 1000);
  const p = (x: number) => String(x).padStart(2, '0');
  const t = p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  return withDate ? p(d.getUTCDate()) + '.' + p(d.getUTCMonth() + 1) + ' ' + t : t;
}

export function tashkentDay(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 5 * 3600 * 1000);
  const p = (x: number) => String(x).padStart(2, '0');
  return p(d.getUTCDate()) + '.' + p(d.getUTCMonth() + 1) + '.' + d.getUTCFullYear();
}

export function errStatus(e: unknown): number | undefined {
  if (e && typeof e === 'object' && 'status' in e && typeof (e as { status: unknown }).status === 'number') return (e as { status: number }).status;
  return undefined;
}

export function norm(s: string) { return s.toLocaleLowerCase('uz').replace(/[\u2018\u2019\u02bb\u02bc`]/g, "'").trim(); }
