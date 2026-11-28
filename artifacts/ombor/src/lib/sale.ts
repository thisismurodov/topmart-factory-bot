import type { OmborAppSaleInput, OmborAppSaleProduct } from '@workspace/api-client-react';
import { fmtNum } from '@/lib/format';

/** Pul: so'm butun, $ ikki kasr — bot cheki bilan bir xil. */
export function money(amount: number, currency: string): string {
  if (currency.toUpperCase() === 'USD') return fmtNum(amount, 2) + ' $';
  return fmtNum(Math.round(amount), 0) + " so'm";
}

/** Serverdagi narx qoidasi (oldindan ko'rish uchun): mos bosqich, bo'lmasa asosiy narx. */
export function priceFor(p: OmborAppSaleProduct, qty: number): { price: number; currency: string } {
  const t = p.tiers.find((x) => x.minQuantity <= qty && qty <= x.maxQuantity);
  return t ? { price: t.price, currency: t.currency.toUpperCase() } : { price: p.price, currency: p.currency.toUpperCase() };
}

export const paymentLabel: Record<string, string> = { naqd: 'Naqd', nasiya: 'Nasiya', aralash: 'Aralash' };
export const statusLabel: Record<string, string> = { paid: "To'langan", pending: 'Nasiya', partial: 'Qisman' };

// ── Natijasi noma'lum savdo (javob kelmagan) — sahifadan chiqilsa ham saqlanadi ──
// Shu ID + tarkib bilan qayta yuborish xavfsiz: server ikkinchi savdo yozmaydi.
export type PendingSale = { clientOpId: string; payload: OmborAppSaleInput; customerName: string; at: number };
const KEY = 'ombor-pending-sale';

export function loadPendingSale(): PendingSale | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as PendingSale;
    return p && typeof p.clientOpId === 'string' && p.payload ? p : null;
  } catch {
    return null;
  }
}
export function savePendingSale(p: PendingSale) {
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* ignore */ }
}
export function clearPendingSale() {
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}

