import { useMemo, useState } from 'react';
import { Link } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import {
  useGetOmborAppExternalProducts, getGetOmborAppExternalProductsQueryKey, useCreateOmborAppExternalPurchase,
  getGetOmborAppStockQueryKey, getGetOmborAppMovementsQueryKey,
  type OmborAppExternalProduct, type OmborAppExternalPurchaseResult,
} from '@workspace/api-client-react';
import { SearchBox, Panel, SectionLabel, ListSkeleton, Empty, InlineError } from '@/components/ui-bits';
import { NumField, TextField, PrimaryBtn, ErrorNote, Done, StickyBar } from '@/components/write-bits';
import { fmtNum, norm } from '@/lib/format';
import { cleanDecimal, errBody } from '@/lib/write';
import { haptic } from '@/lib/telegram';

function purchaseErrorText(e: unknown): string {
  const { status, body } = errBody(e);
  if (status === 401) return 'Sessiya tugadi. Mini App ni qayta oching.';
  if (status === 403) return "Bu amal uchun ruxsat yo'q.";
  if (status === 409) return 'Bu chek raqami avval boshqa ma\u2018lumot bilan kiritilgan. Chek raqamini tekshiring.';
  if (status === 503) return 'Tizim hozir texnik ishda. Birozdan keyin qayta urining.';
  if (status === 400) return "Ma'lumot noto\u2018g\u2018ri" + (body.error ? ` (${body.error})` : '') + '.';
  if (status == null) return "Internet aloqasi yo'q. Qayta yuborish xavfsiz — chek raqami bo\u2018yicha bitta yoziladi.";
  return 'Saqlanmadi (xato ' + status + ').';
}

export default function ExternalPurchasePage() {
  const list = useGetOmborAppExternalProducts({ query: { queryKey: getGetOmborAppExternalProductsQueryKey(), staleTime: 5 * 60_000 } });
  const mut = useCreateOmborAppExternalPurchase();
  const qc = useQueryClient();
  const [product, setProduct] = useState<OmborAppExternalProduct | null>(null);
  const [term, setTerm] = useState('');
  const [supplier, setSupplier] = useState('');
  const [qty, setQty] = useState('');
  const [kg, setKg] = useState('');
  const [cost, setCost] = useState('');
  const [ref, setRef] = useState('');
  const [result, setResult] = useState<OmborAppExternalPurchaseResult | null>(null);

  const t = norm(term);
  const shown = useMemo(() => {
    const ps = list.data ?? [];
    return (t ? ps.filter((p) => norm(p.name).includes(t) || norm(p.sku).includes(t)) : ps).slice(0, 60);
  }, [list.data, t]);

  const q = cleanDecimal(qty, 0);
  const w = cleanDecimal(kg, 3);
  const c = cleanDecimal(cost, 2);
  const errs = {
    qty: q === null || (q !== '' && Number(q) <= 0) ? 'Butun musbat son' : null,
    kg: w === null ? 'Ko\u2018pi bilan 3 kasr xona' : null,
    cost: c === null ? 'Ko\u2018pi bilan 2 kasr xona' : null,
  };
  const ready = !!product && supplier.trim() && ref.trim() && q && Number(q) > 0 && w && Number(w) > 0 && c !== null && c !== '' && !errs.qty && !errs.kg && !errs.cost;

  const submit = () => {
    if (!product || !ready || mut.isPending) return;
    haptic();
    mut.mutate({ data: { productId: product.id, supplier: supplier.trim(), quantity: Number(q), totalWeightKg: w!, totalCost: c!, receiptReference: ref.trim() } }, {
      onSuccess: (r) => {
        setResult(r);
        void qc.invalidateQueries({ queryKey: getGetOmborAppStockQueryKey() });
        void qc.invalidateQueries({ queryKey: getGetOmborAppMovementsQueryKey().slice(0, 1) });
      },
    });
  };

  if (result) {
    return (
      <Done title={result.replayed ? 'Bu chek avval kiritilgan' : 'C-03 ga qabul qilindi'}
        body={<>{product?.name} · <span className="num">{fmtNum(result.quantity)} dona · {fmtNum(Number(result.totalWeightKg))} kg</span>
          {result.replayed && <div className="mt-1 text-[12.5px]">Qayta yozilmadi — qoldiq o'zgarmadi.</div>}</>}>
        <PrimaryBtn testId="button-new-purchase" onClick={() => { setResult(null); setProduct(null); setQty(''); setKg(''); setCost(''); setRef(''); mut.reset(); }}>Yana xarid</PrimaryBtn>
        <Link href="/tarix" className="flex h-12 items-center justify-center rounded-xl border border-border bg-card text-[15px] font-bold">Tarixni ko'rish</Link>
      </Done>
    );
  }

  return (
    <div className="screen pb-16">
      <h1 className="px-1 text-[22px] font-extrabold tracking-tight">Tashqi xarid</h1>
      <p className="px-1 pb-3 text-[12.5px] text-muted-foreground">Top Mart C-03 ga chek bilan kirim</p>
      {!product ? (
        <>
          <SearchBox value={term} onChange={setTerm} placeholder="Mahsulot nomi yoki SKU" testId="input-search-external" />
          <SectionLabel right={list.data ? list.data.length + ' ta' : undefined}>Mahsulot</SectionLabel>
          {list.isPending ? <ListSkeleton rows={6} />
            : list.isError ? <InlineError onRetry={() => list.refetch()} retrying={list.isFetching} />
            : shown.length === 0 ? <Empty title="Mahsulot yo'q" hint="Tashqi xarid mahsulotlari katalogda belgilanadi" />
            : (
              <Panel>
                {shown.map((p, i) => (
                  <button key={p.id} type="button" data-testid={'pick-external-' + p.id} style={{ animationDelay: Math.min(i, 14) * 18 + 'ms' }}
                    onClick={() => { haptic(); setProduct(p); }} className="rise flex w-full items-center gap-3 px-3.5 py-2.5 text-left active:bg-muted/70">
                    <span className="min-w-0 flex-1"><span className="block truncate text-[14.5px] font-semibold">{p.name}</span>
                      <span className="num text-[12px] text-muted-foreground">{p.sku}</span></span>
                  </button>
                ))}
              </Panel>
            )}
        </>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center gap-2 rounded-xl border border-card-border bg-card px-3.5 py-2.5 text-[14px]">
            <span className="min-w-0 flex-1 truncate font-semibold" data-testid="text-external-product">{product.name}</span>
            <button type="button" className="text-[13px] font-semibold text-primary" onClick={() => { setProduct(null); mut.reset(); }}>O'zgartirish</button>
          </div>
          <TextField label="Yetkazib beruvchi" value={supplier} onChange={(v) => setSupplier(v.slice(0, 200))} testId="input-supplier" />
          <div className="grid grid-cols-2 gap-2.5">
            <NumField label="Dona" unit="dona" value={qty} onChange={setQty} decimal={false} testId="input-ext-qty" invalid={!!errs.qty} hint={errs.qty} />
            <NumField label="Jami og'irlik" unit="kg" value={kg} onChange={setKg} testId="input-ext-kg" invalid={!!errs.kg} hint={errs.kg} />
          </div>
          <TextField label="Jami summa" value={cost} onChange={setCost} testId="input-ext-cost" invalid={!!errs.cost} placeholder="0" />
          <TextField label="Chek raqami" value={ref} onChange={(v) => setRef(v.slice(0, 200))} testId="input-ext-ref" placeholder="Masalan: 000123" />
          <p className="px-1 text-[12px] text-muted-foreground">Bir chek raqami bitta marta yoziladi — qayta yuborish xavfsiz.</p>
          {mut.isError && <ErrorNote text={purchaseErrorText(mut.error)} />}
          <StickyBar>
            <PrimaryBtn testId="button-submit-external" onClick={submit} disabled={!ready || mut.isPending}>
              {mut.isPending ? 'Saqlanmoqda...' : 'C-03 ga qabul qilish'}
            </PrimaryBtn>
          </StickyBar>
        </div>
      )}
    </div>
  );
}
