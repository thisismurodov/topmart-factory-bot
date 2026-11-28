// Importsiz modul: api-server testlari to'g'ridan-to'g'ri import qiladi.
// ── Natijasi noma'lum nasiya to'lovi — har savdo uchun alohida, forma yopilsa ham saqlanadi ──
export type PendingPayment = { clientOpId: string; amount: string; at: number };
const payKey = (saleId: number) => `ombor-pending-pay:${saleId}`;

export function loadPendingPayment(saleId: number): PendingPayment | null {
  try {
    const raw = localStorage.getItem(payKey(saleId));
    if (!raw) return null;
    const p = JSON.parse(raw) as PendingPayment;
    return p && typeof p.clientOpId === 'string' && typeof p.amount === 'string' ? p : null;
  } catch {
    return null;
  }
}
export function savePendingPayment(saleId: number, p: PendingPayment) {
  try { localStorage.setItem(payKey(saleId), JSON.stringify(p)); } catch { /* ignore */ }
}
export function clearPendingPayment(saleId: number) {
  try { localStorage.removeItem(payKey(saleId)); } catch { /* ignore */ }
}
