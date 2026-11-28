import type { OmborAppLocation } from '@workspace/api-client-react';

export type MoveType = 'IN' | 'OUT' | 'TRANSFER';

export const moveSlug: Record<string, MoveType> = { kirim: 'IN', chiqim: 'OUT', otkazish: 'TRANSFER' };
export const moveTitle: Record<MoveType, string> = { IN: 'Kirim', OUT: 'Chiqim', TRANSFER: "O'tkazish" };

/** Savat uchun bitta amal ID si (server shu ID bilan qayta yuborishni bitta yozuv deb biladi). */
export function newOpId(): string {
  try {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return 'ma-' + crypto.randomUUID().replace(/-/g, '');
  } catch { /* ignore */ }
  return 'ma-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 14);
}

/** C-03 (Top Mart) va mashinalar bu amallar orqali o'zgarmaydi — bot bilan bir xil. */
export const isRestricted = (l: Pick<OmborAppLocation, 'name' | 'locationType'>) =>
  l.name.trim().toUpperCase() === 'C-03' || l.locationType === 'vehicle';

/** Bo'lim joyiga faqat ishlab chiqarish topshirig'i orqali kiritiladi. */
export const canReceive = (l: OmborAppLocation) => !isRestricted(l) && l.locationType !== 'department' && l.kind !== 'department';
export const canSend = (l: OmborAppLocation) => !isRestricted(l);

/** "1,5" → "1.5"; ruxsat etilgan kasr xonadan oshsa null. Bo'sh → "". */
export function cleanDecimal(v: string, scale: number): string | null {
  const s = v.trim().replace(',', '.');
  if (s === '') return '';
  if (!/^\d{1,12}(\.\d*)?$/.test(s)) return null;
  const [i, f = ''] = s.split('.');
  const frac = f.replace(/0+$/, '');
  if (frac.length > scale) return null;
  return frac ? `${Number(i)}.${frac}` : String(Number(i));
}

export type ApiErrBody = { error?: string; code?: string; lineIndex?: number | null };

export function errBody(e: unknown): { status?: number; body: ApiErrBody } {
  const any = e as { status?: number; data?: unknown } | null;
  const data = any && typeof any.data === 'object' && any.data ? (any.data as ApiErrBody) : {};
  return { status: typeof any?.status === 'number' ? any.status : undefined, body: data };
}

/**
 * Amal aniq YOZILMAGANINI isbotlaydigan javoblar: faqat yozuvchi idempotentlik tekshiruvidan
 * keyin qaytaradigan (yoki bir xil so'rovga doim bir xil) xatolar — 400/404/409/422.
 * 401/403/429/503 va 5xx/tarmoq yozuvchigacha qaytadi: oldingi urinish yozilgan bo'lishi
 * mumkin — natija NOMA'LUM, kalit va tarkib saqlanadi.
 */
export function isDefiniteReject(status: number | undefined): boolean {
  return status != null && [400, 404, 409, 422].includes(status);
}

/** Ledger xatolari serverdan o'zbekcha keladi; qolganlari holat bo'yicha. */
export function moveErrorText(e: unknown): string {
  const { status, body } = errBody(e);
  if (status === 401) return 'Sessiya tugadi. Mini App ni qayta oching.';
  if (status === 403) return "Bu amal uchun ruxsat yo'q.";
  if (status === 503) return 'Tizim hozir texnik ishda. Birozdan keyin qayta urining.';
  if (status === 429) return "Juda ko'p so'rov. Bir daqiqadan keyin urining.";
  if (body.error) return body.error;
  if (status == null) return "Internet aloqasi yo'q.";
  return 'Server xatosi (' + status + ').';
}

/** Xom ashyo / yarim tayyor chiqimi maqsad orqali o'tadi (bot «➖ Chiqim» bilan bir xil). */
export const isProductionKind = (productType: string) => productType === 'raw' || productType === 'pre-finished';
