import { useMemo, useState } from 'react';
import { Link } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { Trash2, Plus, UserPlus, UserRound, ChevronRight, AlertTriangle, Store } from 'lucide-react';
import {
  useGetOmborAppSalesCatalog, getGetOmborAppSalesCatalogQueryKey,
  useGetOmborAppSaleCustomers, getGetOmborAppSaleCustomersQueryKey,
  useCreateOmborAppSaleCustomer, useCreateOmborAppSale,
  getGetOmborAppSalesQueryKey, getGetOmborAppDebtsQueryKey, getGetOmborAppStockQueryKey,
  type OmborAppSaleCustomer, type OmborAppSaleProduct, type OmborAppSaleInput, type OmborAppSaleResult,
} from '@workspace/api-client-react';
import { SearchBox, Panel, SectionLabel, ListSkeleton, Empty, InlineError } from '@/components/ui-bits';
import { NumField, TextField, PrimaryBtn, ErrorNote, Done, StickyBar } from '@/components/write-bits';
import { fmtNum, norm } from '@/lib/format';
import { newOpId, cleanDecimal, moveErrorText, errBody, isDefiniteReject } from '@/lib/write';
import { money, priceFor, paymentLabel, loadPendingSale, savePendingSale, clearPendingSale, type PendingSale } from '@/lib/sale';
import { haptic } from '@/lib/telegram';
import { cn } from '@/lib/utils';

type Line = { product: OmborAppSaleProduct; quantity: string; bags: string };
type Pay = 'naqd' | 'nasiya' | 'aralash';

export default function SaleNewPage() {
  const [pending, setPending] = useState<PendingSale | null>(loadPendingSale);
  if (pending) return <PendingResend pending={pending} onDone={() => setPending(null)} />;
  return <SaleFlow />;
}

/** Oldingi savdo javobsiz qolgan: faqat o'sha savdoni qayta yuborish (ikkinchi savdo yozilmaydi). */
function PendingResend({ pending, onDone }: { pending: PendingSale; onDone: () => void }) {
  const mut = useCreateOmborAppSale();
  const qc = useQueryClient();
  const [result, setResult] = useState<OmborAppSaleResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const resend = () => {
    setError(null);
    mut.mutate({ data: pending.payload }, {
      onSuccess: (r) => {
        clearPendingSale(); setResult(r); haptic();
        void qc.invalidateQueries({ queryKey: getGetOmborAppSalesQueryKey() });
      },
      onError: (e) => {
        const { status } = errBody(e);
        if (isDefiniteReject(status)) clearPendingSale();
        setError(moveErrorText(e) + (isDefiniteReject(status) ? ' Savdo yozilmadi.' : ' Natija hali noma’lum — qayta urining.'));
      },
    });
  };
  if (result) return <SaleDone r={result} onNew={onDone} />;
  return (
    <div className="screen space-y-3" data-testid="state-pending-sale">
      <h1 className="px-1 text-[22px] font-extrabold tracking-tight">Tugallanmagan savdo</h1>
      <div className="flex gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-3 text-[13.5px]">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
        <span>
          <b>{pending.customerName}</b> uchun savdo ({pending.payload.items.length} ta mahsulot) yuborilgan, lekin javob kelmagan.
          Uni qayta yuboring — savdo ikki marta yozilmaydi.
        </span>
      </div>
      {error && <ErrorNote text={error} />}
      <PrimaryBtn onClick={resend} disabled={mut.isPending} testId="button-resend-sale">
        {mut.isPending ? 'Yuborilmoqda…' : 'Qayta yuborish'}
      </PrimaryBtn>
      {!loadPendingSale() && (
        <PrimaryBtn tone="muted" onClick={onDone} testId="button-new-sale-after-reject">Yangi savdo</PrimaryBtn>
      )}
    </div>
  );
}

function SaleDone({ r, onNew }: { r: OmborAppSaleResult; onNew: () => void }) {
  const s = r.sale;
  return (
    <Done title={`Savdo #${s.id} saqlandi`} body={
      <span>
        {s.customerName} · {money(s.totalAmount, s.currency)}
        {s.debtAmount > 0 && <><br />Nasiya: <b>{money(s.debtAmount, s.currency)}</b></>}
        <br />{r.replayed ? 'Avval saqlangan savdo (qayta yozilmadi).' : r.receiptSent ? 'Chek Telegram chatingizga yuborildi.' : 'Chek yuborilmadi — savdo saqlandi.'}
      </span>}>
      <Link href={`/savdo/${s.id}`} data-testid="link-sale-detail"
        className="flex h-12 w-full items-center justify-center rounded-xl border border-border bg-card text-[15px] font-bold">
        Savdoni ko‘rish
      </Link>
      <PrimaryBtn onClick={onNew} testId="button-new-sale">Yangi savdo</PrimaryBtn>
    </Done>
  );
}

function SaleFlow() {
  const [customer, setCustomer] = useState<OmborAppSaleCustomer | null>(null);
  const [flowKey, setFlowKey] = useState(0);
  if (!customer) return <CustomerPick onPick={setCustomer} />;
  return <Basket key={flowKey} customer={customer} onChangeCustomer={() => setCustomer(null)}
    onNew={() => { setCustomer(null); setFlowKey((k) => k + 1); }} />;
}

function CustomerPick({ onPick }: { onPick: (c: OmborAppSaleCustomer) => void }) {
  const [term, setTerm] = useState('');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const list = useGetOmborAppSaleCustomers(undefined, { query: { queryKey: getGetOmborAppSaleCustomersQueryKey(), staleTime: 60_000 } });
  const create = useCreateOmborAppSaleCustomer();
  const qc = useQueryClient();
  const t = norm(term);
  const rows = (list.data ?? []).filter((c) => !t || norm(c.name + ' ' + c.phone + ' ' + c.company).includes(t));

  return (
    <div className="screen">
      <div className="px-1 pb-3">
        <h1 className="text-[22px] font-extrabold tracking-tight">Yangi savdo</h1>
        <p className="text-[12.5px] text-muted-foreground">1-qadam: mijozni tanlang</p>
      </div>
      {creating ? (
        <div className="space-y-3 rounded-xl border border-card-border bg-card p-3.5">
          <TextField label="Mijoz nomi" value={name} onChange={setName} testId="input-customer-name" placeholder="Masalan: Akmal aka (Chorsu)" />
          <TextField label="Telefon (ixtiyoriy)" value={phone} onChange={setPhone} testId="input-customer-phone" placeholder="+998" />
          {create.isError && <ErrorNote text={moveErrorText(create.error)} />}
          <PrimaryBtn disabled={name.trim().length < 2 || create.isPending} testId="button-create-customer"
            onClick={() => create.mutate({ data: { name: name.trim(), phone: phone.trim() } }, {
              onSuccess: (c) => { void qc.invalidateQueries({ queryKey: getGetOmborAppSaleCustomersQueryKey() }); onPick(c); },
            })}>
            {create.isPending ? 'Saqlanmoqda…' : 'Saqlash va tanlash'}
          </PrimaryBtn>
          <PrimaryBtn tone="muted" onClick={() => setCreating(false)} testId="button-cancel-customer">Bekor</PrimaryBtn>
        </div>
      ) : (
        <>
          <SearchBox value={term} onChange={setTerm} placeholder="Mijoz nomi yoki telefon" testId="input-customer-search" />
          <button type="button" onClick={() => { setCreating(true); setName(term); }} data-testid="button-new-customer"
            className="mt-2 flex w-full items-center gap-2 rounded-xl border border-dashed border-primary/50 px-3.5 py-3 text-[14px] font-semibold text-primary active:bg-primary/5">
            <UserPlus className="h-4 w-4" /> Yangi mijoz qo‘shish
          </button>
          <SectionLabel right={list.data ? `${rows.length} ta` : undefined}>Mijozlar</SectionLabel>
          {list.isPending ? <ListSkeleton rows={6} /> : list.isError ? <InlineError onRetry={() => list.refetch()} retrying={list.isFetching} /> :
            rows.length === 0 ? <Empty title="Mijoz topilmadi" hint="Yangi mijoz qo‘shing" /> : (
              <Panel>
                {rows.slice(0, 80).map((c) => (
                  <button key={c.id} type="button" onClick={() => onPick(c)} data-testid={`row-customer-${c.id}`}
                    className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left active:bg-muted/70">
                    {c.topmart
                      ? <Store className="h-4 w-4 shrink-0 text-primary" />
                      : <UserRound className="h-4 w-4 shrink-0 text-muted-foreground" />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-semibold">{c.name}</span>
                      {c.topmart
                        ? <span className="block truncate text-[12px] text-primary">C-03 omboriga · faqat nasiya</span>
                        : (c.phone || c.company) && <span className="block truncate text-[12px] text-muted-foreground">{[c.phone, c.company].filter(Boolean).join(' · ')}</span>}
                    </span>
                    <ChevronRight className="h-4 w-4 text-muted-foreground/60" />
                  </button>
                ))}
              </Panel>
            )}
        </>
      )}
    </div>
  );
}

const qtyValid = (p: OmborAppSaleProduct, q: string) => {
  const c = cleanDecimal(q, p.unitType === 'kg' ? 3 : 0);
  return c != null && c !== '' && Number(c) > 0 ? c : null;
};
/** kg mahsulotda qop/tara hisobi bo'lsa (C-25 ip kabi) — tara soni majburiy. */
const needsBags = (p: OmborAppSaleProduct) => p.unitType === 'kg' && p.availableBags > 0;
const bagsValid = (b: string) => (/^\d+$/.test(b.trim()) ? Number(b.trim()) : null);

function Basket({ customer, onChangeCustomer, onNew }: { customer: OmborAppSaleCustomer; onChangeCustomer: () => void; onNew: () => void }) {
  const catalog = useGetOmborAppSalesCatalog({ query: { queryKey: getGetOmborAppSalesCatalogQueryKey(), staleTime: 30_000 } });
  const qc = useQueryClient();
  const mut = useCreateOmborAppSale();
  const [lines, setLines] = useState<Line[]>([]);
  const [term, setTerm] = useState('');
  const tm = customer.topmart;
  const [pay, setPay] = useState<Pay>(tm ? 'nasiya' : 'naqd');
  const [paid, setPaid] = useState('');
  const [note, setNote] = useState('');
  const [review, setReview] = useState(false);
  const [opId, setOpId] = useState(newOpId);
  const [sent, setSent] = useState<OmborAppSaleInput | null>(null);
  const [result, setResult] = useState<OmborAppSaleResult | null>(null);
  const locked = sent != null;
  const change = (f: () => void) => { if (locked) return; f(); setOpId(newOpId()); mut.reset(); };

  const currency = lines[0] ? priceFor(lines[0].product, Number(qtyValid(lines[0].product, lines[0].quantity) ?? 1)).currency : null;
  const priced = lines.map((l) => {
    const q = qtyValid(l.product, l.quantity);
    const pr = priceFor(l.product, Number(q ?? 0));
    const over = q != null && Number(q) > l.product.available + 1e-9;
    const nb = needsBags(l.product);
    const b = nb ? bagsValid(l.bags) : null;
    const bagsErr = nb && (b == null || b > l.product.availableBags);
    return { ...l, q, pr, total: q ? Math.round(Number(q) * pr.price * 100) / 100 : 0, over, nb, b, bagsErr };
  });
  const mixed = new Set(priced.map((l) => l.pr.currency)).size > 1;
  const total = Math.round(priced.reduce((s, l) => s + l.total, 0) * 100) / 100;
  const paidClean = cleanDecimal(paid, 2);
  const paidNum = pay === 'naqd' ? total : pay === 'nasiya' ? 0 : Number(paidClean || 0);
  const debt = Math.max(0, Math.round((total - paidNum) * 100) / 100);
  const lineErr = priced.some((l) => l.q == null || l.over || l.pr.price <= 0 || l.bagsErr);
  const payErr = pay === 'aralash' && (paidClean == null || paidClean === '' || paidNum > total);
  const canReview = lines.length > 0 && !lineErr && !mixed && !payErr;

  const t = norm(term);
  const inBasket = new Set(lines.map((l) => l.product.id));
  const candidates = useMemo(() => (catalog.data ?? [])
    .filter((p) => !inBasket.has(p.id) && (!t || norm(p.name + ' ' + p.sku).includes(t)))
    .sort((a, b) => Number(b.available > 0) - Number(a.available > 0) || a.name.localeCompare(b.name))
    .slice(0, 40), [catalog.data, t, lines]); // eslint-disable-line react-hooks/exhaustive-deps

  const serverLine = (() => {
    const { status, body } = errBody(mut.error);
    return status && body.lineIndex != null ? body.lineIndex : null;
  })();

  const submit = () => {
    const payload: OmborAppSaleInput = sent ?? {
      clientOpId: opId, customerId: customer.id, paymentType: pay,
      paidAmount: pay === 'aralash' ? paidClean || '0' : null, note: note.trim(),
      items: priced.map((l) => (l.nb ? { productId: l.product.id, quantity: l.q!, bags: l.b! } : { productId: l.product.id, quantity: l.q! })),
    };
    setSent(payload);
    savePendingSale({ clientOpId: payload.clientOpId, payload, customerName: customer.name, at: Date.now() });
    mut.mutate({ data: payload }, {
      onSuccess: (r) => {
        clearPendingSale(); setSent(null); setResult(r); haptic();
        void qc.invalidateQueries({ queryKey: getGetOmborAppSalesQueryKey() });
        void qc.invalidateQueries({ queryKey: getGetOmborAppDebtsQueryKey() });
        void qc.invalidateQueries({ queryKey: getGetOmborAppSalesCatalogQueryKey() });
        void qc.invalidateQueries({ queryKey: getGetOmborAppStockQueryKey() });
      },
      onError: (e) => {
        if (isDefiniteReject(errBody(e).status)) {
          // Aniq rad: hech narsa yozilmagan — tahrir ochiladi, katalog qoldig'i yangilanadi.
          clearPendingSale(); setSent(null);
          void qc.invalidateQueries({ queryKey: getGetOmborAppSalesCatalogQueryKey() });
        }
      },
    });
  };

  if (result) return <SaleDone r={result} onNew={onNew} />;

  const errText = mut.isError
    ? moveErrorText(mut.error) + (locked ? ' Natija noma’lum: «Qayta yuborish» ni bosing — savdo ikki marta yozilmaydi.' : '')
    : null;

  return (
    <div className="screen pb-24">
      <div className="px-1 pb-2">
        <h1 className="text-[22px] font-extrabold tracking-tight">Yangi savdo</h1>
      </div>
      <button type="button" onClick={() => !locked && onChangeCustomer()} disabled={locked} data-testid="button-change-customer"
        className="flex w-full items-center gap-3 rounded-xl border border-card-border bg-card px-3.5 py-3 text-left disabled:opacity-70">
        <UserRound className="h-5 w-5 text-primary" />
        <span className="min-w-0 flex-1">
          <span className="block text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Mijoz</span>
          <span className="block truncate text-[16px] font-bold" data-testid="text-sale-customer">{customer.name}</span>
        </span>
        {!locked && <span className="text-[12.5px] font-semibold text-primary">O‘zgartirish</span>}
      </button>

      <SectionLabel right={currency ? `Valyuta: ${currency}` : undefined}>Savat</SectionLabel>
      {lines.length === 0 ? <Empty title="Savat bo‘sh" hint="Pastdan mahsulot qidirib qo‘shing" /> : (
        <div className="space-y-2">
          {priced.map((l, i) => (
            <div key={l.product.id} data-testid={`row-sale-line-${i}`}
              className={cn('rounded-xl border bg-card p-3', serverLine === i || l.over || l.q == null || l.pr.price <= 0 || l.bagsErr ? 'border-destructive/50' : 'border-card-border')}>
              <div className="mb-2 flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[15px] font-bold">{l.product.name}</div>
                  <div className="text-[12px] text-muted-foreground">
                    Qoldiq: <span className="num">{fmtNum(l.product.available)}</span> {l.product.unitType}
                    {l.nb && <> · <span className="num">{fmtNum(l.product.availableBags)}</span> tara</>} · {money(l.pr.price, l.pr.currency)}/{l.product.unitType}
                  </div>
                </div>
                {!locked && (
                  <button type="button" onClick={() => change(() => setLines((ls) => ls.filter((_, j) => j !== i)))}
                    aria-label="O‘chirish" data-testid={`button-remove-line-${i}`} className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground active:bg-muted">
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
              <NumField label={l.product.unitType === 'kg' ? 'Og‘irlik' : 'Soni'} unit={l.product.unitType} value={l.quantity}
                decimal={l.product.unitType === 'kg'} testId={`input-sale-qty-${i}`}
                onChange={(v) => change(() => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, quantity: v } : x))))}
                invalid={l.q == null || l.over || l.pr.price <= 0}
                hint={l.q == null ? (l.product.unitType === 'kg' ? 'Musbat son, ko‘pi bilan 3 kasr xona' : 'Butun son kiriting')
                  : l.over ? `Qoldiqdan ko‘p (bor: ${fmtNum(l.product.available)} ${l.product.unitType})`
                  : l.pr.price <= 0 ? `Bu miqdor uchun narx yo‘q (${l.product.tiers.filter((x) => x.price > 0).map((x) => `${fmtNum(x.minQuantity)}–${fmtNum(x.maxQuantity)}`).join(', ')} ${l.product.unitType})`
                  : <>Summa: <b className="num">{money(l.total, l.pr.currency)}</b></>} />
              {l.nb && (
                <div className="mt-2">
                  <NumField label="Tara soni" unit="ta" value={l.bags} decimal={false} testId={`input-sale-bags-${i}`}
                    onChange={(v) => change(() => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, bags: v } : x))))}
                    invalid={l.bagsErr}
                    hint={l.b == null ? 'Tara sonini kiriting (butun son, yo‘q bo‘lsa 0)'
                      : l.bagsErr ? `Taradan ko‘p (bor: ${fmtNum(l.product.availableBags)})` : 'Ombordan kg va tara soni ayriladi'} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {mixed && <div className="mt-2"><ErrorNote text="Bitta savdoda UZS va USD aralashmaydi. Ularni alohida savdolarga ajrating." /></div>}

      {!locked && !review && (
        <>
          <SectionLabel right={lines.length > 0 ? 'bir nechta tanlash mumkin' : undefined}>{lines.length > 0 ? 'Yana mahsulot qo‘shish' : 'Mahsulot qo‘shish'}</SectionLabel>
          <SearchBox value={term} onChange={setTerm} placeholder="Mahsulot nomi yoki kodi" testId="input-sale-product-search" />
          <div className="mt-2">
            {catalog.isPending ? <ListSkeleton rows={5} /> : catalog.isError ? <InlineError onRetry={() => catalog.refetch()} retrying={catalog.isFetching} /> :
              candidates.length === 0 ? <Empty title="Mahsulot topilmadi" /> : (
                <Panel>
                  {candidates.map((p) => {
                    const pc = p.currency.toUpperCase();
                    const wrongCur = currency != null && pc !== currency && !p.tiers.some((x) => x.currency.toUpperCase() === currency);
                    const disabled = p.available <= 0 || wrongCur || (p.price <= 0 && !p.tiers.some((x) => x.price > 0));
                    return (
                      <button key={p.id} type="button" disabled={disabled} data-testid={`row-sale-product-${p.id}`}
                        onClick={() => { change(() => setLines((ls) => [...ls, { product: p, quantity: '', bags: '' }])); setTerm(''); }}
                        className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left active:bg-muted/70 disabled:opacity-45">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-semibold">{p.name}</span>
                          <span className="block text-[12px] text-muted-foreground">
                            {p.price > 0 ? money(p.price, pc) + '/' + p.unitType : p.tiers.some((x) => x.price > 0) ? 'Narx miqdorga qarab' : 'Narx yo‘q'}
                            {wrongCur && ' · boshqa valyuta'}
                          </span>
                        </span>
                        <span className={cn('num text-[14px] font-semibold', p.available <= 0 && 'text-destructive')}>
                          {fmtNum(p.available)} <span className="text-[11px] text-muted-foreground">{p.unitType}</span>
                        </span>
                      </button>
                    );
                  })}
                </Panel>
              )}
          </div>
        </>
      )}

      {review && (
        <>
          {!locked && (
            <button type="button" onClick={() => { haptic(); setReview(false); }} data-testid="button-sale-add-more"
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-primary/50 px-3.5 py-3 text-[14px] font-semibold text-primary active:bg-primary/5">
              <Plus className="h-4 w-4" /> Yana mahsulot qo‘shish
            </button>
          )}
          <SectionLabel>To‘lov</SectionLabel>
          {tm ? (
            <div className="rounded-xl border border-primary/40 bg-primary/5 px-3.5 py-3 text-[13.5px]" data-testid="note-topmart-sale">
              <b>Nasiya.</b> Mahsulot zavod omboridan <b>C-03 (Top Mart)</b> omboriga o‘tkaziladi, summa Top Mart qarziga yoziladi.
            </div>
          ) : (
          <div className="grid grid-cols-3 gap-2">
            {(['naqd', 'nasiya', 'aralash'] as Pay[]).map((p) => (
              <button key={p} type="button" disabled={locked} onClick={() => change(() => setPay(p))} data-testid={`button-pay-${p}`}
                className={cn('h-11 rounded-xl border text-[14px] font-bold', pay === p ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card')}>
                {paymentLabel[p]}
              </button>
            ))}
          </div>
          )}
          {pay === 'aralash' && (
            <div className="mt-2">
              <NumField label="To‘langan summa" unit={currency === 'USD' ? '$' : "so'm"} value={paid} testId="input-paid"
                step={currency === 'USD' ? 1 : 1000}
                onChange={(v) => change(() => setPaid(v))} invalid={payErr}
                hint={payErr ? 'Jamidan oshmasin, ko‘pi bilan 2 kasr xona' : undefined} />
            </div>
          )}
          <div className="mt-2">
            <TextField label="Izoh (ixtiyoriy)" value={note} onChange={(v) => change(() => setNote(v))} testId="input-sale-note" />
          </div>
          <div className="mt-3 space-y-1 rounded-xl border border-card-border bg-card px-3.5 py-3 text-[14px]" data-testid="panel-sale-totals">
            <div className="flex justify-between"><span>Jami</span><b className="num" data-testid="text-sale-total">{money(total, currency ?? 'UZS')}</b></div>
            <div className="flex justify-between"><span>To‘landi</span><span className="num">{money(paidNum, currency ?? 'UZS')}</span></div>
            <div className="flex justify-between"><span>Nasiya</span><b className={cn('num', debt > 0 && 'text-destructive')} data-testid="text-sale-debt">{money(debt, currency ?? 'UZS')}</b></div>
          </div>
        </>
      )}

      {errText && <div className="mt-3"><ErrorNote text={errText} /></div>}

      <StickyBar>
        {!review ? (
          <PrimaryBtn disabled={!canReview && !(lines.length > 0 && !lineErr && !mixed)} onClick={() => setReview(true)} testId="button-sale-review">
            Davom etish · {money(total, currency ?? 'UZS')}
          </PrimaryBtn>
        ) : (
          <div className="flex gap-2">
            {!locked && <div className="w-1/3"><PrimaryBtn tone="muted" onClick={() => setReview(false)} testId="button-sale-back">Orqaga</PrimaryBtn></div>}
            <div className="flex-1">
              <PrimaryBtn disabled={(!canReview && !locked) || mut.isPending} onClick={submit} testId="button-sale-confirm">
                {mut.isPending ? 'Saqlanmoqda…' : locked ? 'Qayta yuborish' : `Tasdiqlash · ${money(total, currency ?? 'UZS')}`}
              </PrimaryBtn>
            </div>
          </div>
        )}
      </StickyBar>
    </div>
  );
}
