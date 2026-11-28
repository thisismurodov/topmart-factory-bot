import { useState } from 'react';
import { useParams } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import {
  useGetOmborAppDebts, getGetOmborAppDebtsQueryKey, useGetOmborAppCustomerDebts, getGetOmborAppCustomerDebtsQueryKey,
  useCreateOmborAppSalePayment, getGetOmborAppSalesQueryKey,
  type OmborAppDebtSale, type OmborAppSalePaymentResult,
} from '@workspace/api-client-react';
import { Panel, SectionLabel, ListSkeleton, Empty, InlineError, RefreshBtn, RowLink } from '@/components/ui-bits';
import { NumField, PrimaryBtn, ErrorNote } from '@/components/write-bits';
import { tashkentDay } from '@/lib/format';
import { newOpId, cleanDecimal, moveErrorText, errBody, isDefiniteReject } from '@/lib/write';
import { money } from '@/lib/sale';
import { loadPendingPayment, savePendingPayment, clearPendingPayment } from '@/lib/pending-payment';
import { StatusTag } from '@/pages/sales';
import { haptic } from '@/lib/telegram';
import { cn } from '@/lib/utils';

const daysSince = (iso: string) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));
const urgency = (d: number) => (d >= 30 ? 'text-destructive' : d >= 14 ? 'text-amber-600' : 'text-muted-foreground');

export default function DebtsPage() {
  const q = useGetOmborAppDebts({ query: { queryKey: getGetOmborAppDebtsQueryKey(), staleTime: 30_000 } });
  return (
    <div className="screen">
      <div className="flex items-start justify-between px-1 pb-3">
        <div>
          <h1 className="text-[22px] font-extrabold tracking-tight">Nasiyalar</h1>
          <p className="text-[12.5px] text-muted-foreground">Qarzdor mijozlar va to‘lov qabul qilish</p>
        </div>
        <RefreshBtn onClick={() => q.refetch()} spinning={q.isFetching} />
      </div>
      {q.isPending ? <ListSkeleton /> : q.isError ? <InlineError onRetry={() => q.refetch()} retrying={q.isFetching} /> : (
        <>
          <div className="grid grid-cols-2 gap-2" data-testid="panel-debt-totals">
            <div className="rounded-xl border border-card-border bg-card px-3 py-2">
              <div className="text-[11px] font-semibold uppercase text-muted-foreground">Jami UZS</div>
              <div className="num text-[16px] font-bold text-destructive">{money(q.data.totalUzs, 'UZS')}</div>
            </div>
            <div className="rounded-xl border border-card-border bg-card px-3 py-2">
              <div className="text-[11px] font-semibold uppercase text-muted-foreground">Jami USD</div>
              <div className="num text-[16px] font-bold text-destructive">{money(q.data.totalUsd, 'USD')}</div>
            </div>
          </div>
          <SectionLabel right={`${q.data.customerCount} ta mijoz`}>Qarzdorlar</SectionLabel>
          {q.data.customers.length === 0 ? <Empty title="Nasiya yo‘q" hint="Barcha savdolar to‘langan" /> : (
            <Panel>
              {q.data.customers.map((c, i) => {
                const d = daysSince(c.oldestSale);
                return (
                  <RowLink key={c.customerId} href={`/savdo/nasiya/${c.customerId}`} i={i} testId={`row-debtor-${c.customerId}`}>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[15px] font-semibold">{c.customerName}</div>
                      <div className="text-[12px] text-muted-foreground">
                        {c.saleCount} ta savdo · <span className={urgency(d)}>{d} kun</span>{c.phone && ` · ${c.phone}`}
                      </div>
                    </div>
                    <div className="num text-right text-[14px] font-bold text-destructive">
                      {c.debtUzs > 0 && <div>{money(c.debtUzs, 'UZS')}</div>}
                      {c.debtUsd > 0 && <div>{money(c.debtUsd, 'USD')}</div>}
                    </div>
                  </RowLink>
                );
              })}
            </Panel>
          )}
        </>
      )}
    </div>
  );
}

export function CustomerDebtsPage() {
  const { customerId } = useParams<{ customerId: string }>();
  const cid = Number(customerId);
  const q = useGetOmborAppCustomerDebts(cid, { query: { queryKey: getGetOmborAppCustomerDebtsQueryKey(cid), enabled: Number.isSafeInteger(cid) } });
  const debts = useGetOmborAppDebts({ query: { queryKey: getGetOmborAppDebtsQueryKey(), staleTime: 30_000 } });
  const [open, setOpen] = useState<number | null>(null);
  const name = debts.data?.customers.find((c) => c.customerId === cid)?.customerName;
  return (
    <div className="screen">
      <div className="px-1 pb-3">
        <h1 className="text-[22px] font-extrabold tracking-tight" data-testid="text-debtor-name">{name ?? 'Mijoz nasiyasi'}</h1>
        <p className="text-[12.5px] text-muted-foreground">To‘lovni savdo bo‘yicha qabul qiling</p>
      </div>
      {q.isPending ? <ListSkeleton rows={4} /> : q.isError ? <InlineError onRetry={() => q.refetch()} retrying={q.isFetching} /> :
        q.data.length === 0 ? <Empty title="Ochiq nasiya yo‘q" /> : (
          <div className="space-y-2">
            {q.data.map((s) => (
              <DebtCard key={s.id} s={s} customerId={cid} open={open === s.id} onToggle={() => setOpen(open === s.id ? null : s.id)} />
            ))}
          </div>
        )}
    </div>
  );
}

function DebtCard({ s, customerId, open, onToggle }: { s: OmborAppDebtSale; customerId: number; open: boolean; onToggle: () => void }) {
  const d = daysSince(s.createdAt);
  return (
    <div className="rounded-xl border border-card-border bg-card" data-testid={`card-debt-${s.id}`}>
      <button type="button" onClick={onToggle} className="flex w-full items-center gap-3 px-3.5 py-3 text-left" data-testid={`button-debt-${s.id}`}>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5"><span className="text-[15px] font-bold">#{s.id}</span><StatusTag s={s.status} /></div>
          <div className="text-[12px] text-muted-foreground">
            {tashkentDay(s.createdAt)} · <span className={urgency(d)}>{d} kun</span> · jami {money(s.totalAmount, s.currency)}
          </div>
          {s.note && <div className="truncate text-[12px] text-muted-foreground">{s.note}</div>}
        </div>
        <div className="num text-[15px] font-bold text-destructive">{money(s.debtAmount, s.currency)}</div>
      </button>
      {open && <PayForm s={s} customerId={customerId} />}
    </div>
  );
}

function PayForm({ s, customerId }: { s: OmborAppDebtSale; customerId: number }) {
  const qc = useQueryClient();
  const mut = useCreateOmborAppSalePayment();
  // Natijasi noma'lum to'lov: summa va ID localStorage'da (forma yopilsa / sahifadan chiqilsa ham)
  // qulflanadi — faqat o'sha ID bilan qayta yuboriladi, ikkinchi to'lov yozilmaydi.
  const [pending] = useState(() => loadPendingPayment(s.id));
  const [amount, setAmount] = useState(pending?.amount ?? '');
  const [opId, setOpId] = useState(() => pending?.clientOpId ?? newOpId());
  const [sent, setSent] = useState<string | null>(pending?.amount ?? null);
  const [done, setDone] = useState<OmborAppSalePaymentResult | null>(null);
  const clean = cleanDecimal(amount, 2);
  const n = Number(clean || 0);
  const invalid = amount !== '' && (clean == null || n <= 0 || n > s.debtAmount + 0.01);
  const cur = s.currency;

  const submit = () => {
    const amt = sent ?? clean!;
    setSent(amt);
    savePendingPayment(s.id, { clientOpId: opId, amount: amt, at: Date.now() });
    mut.mutate({ id: s.id, data: { clientOpId: opId, amount: amt } }, {
      onSuccess: (r) => {
        clearPendingPayment(s.id); setSent(null); setDone(r); haptic();
        void qc.invalidateQueries({ queryKey: getGetOmborAppDebtsQueryKey() });
        void qc.invalidateQueries({ queryKey: getGetOmborAppCustomerDebtsQueryKey(customerId) });
        void qc.invalidateQueries({ queryKey: getGetOmborAppSalesQueryKey() });
      },
      onError: (e) => {
        if (isDefiniteReject(errBody(e).status)) { clearPendingPayment(s.id); setSent(null); setOpId(newOpId()); }
      },
    });
  };

  if (done) {
    return (
      <div className="border-t border-border px-3.5 py-3 text-[14px]" data-testid="state-payment-done">
        <b>{money(done.amount, done.currency)}</b> qabul qilindi{done.replayed ? ' (avval saqlangan)' : ''}.{' '}
        {done.debtAmount > 0 ? <>Qolgan nasiya: <b className="text-destructive">{money(done.debtAmount, done.currency)}</b></> : 'Nasiya to‘liq yopildi.'}
      </div>
    );
  }
  return (
    <div className="space-y-2 border-t border-border px-3.5 py-3">
      <NumField label="To‘lov summasi" unit={cur === 'USD' ? '$' : "so'm"} value={sent ?? amount} testId={`input-pay-${s.id}`}
        step={cur === 'USD' ? 1 : 1000}
        onChange={(v) => { if (sent) return; setAmount(v); setOpId(newOpId()); mut.reset(); }} invalid={invalid}
        hint={invalid ? `0 dan katta va ${money(s.debtAmount, cur)} dan oshmasin` : `Qolgan: ${money(s.debtAmount, cur)}`} />
      {!sent && (
        <button type="button" onClick={() => { setAmount(String(s.debtAmount)); setOpId(newOpId()); mut.reset(); }}
          className="text-[13px] font-semibold text-primary" data-testid={`button-pay-all-${s.id}`}>Hammasi ({money(s.debtAmount, cur)})</button>
      )}
      {sent && !mut.isError && !mut.isPending && <ErrorNote text="Oldingi to‘lovning natijasi noma’lum. «Qayta yuborish» ni bosing — u ikki marta yozilmaydi." />}
      {mut.isError && <ErrorNote text={moveErrorText(mut.error) + (sent ? ' Natija noma’lum: «Qayta yuborish» ni bosing — to‘lov ikki marta yozilmaydi.' : '')} />}
      <PrimaryBtn disabled={(!sent && (amount === '' || invalid)) || mut.isPending} onClick={submit} testId={`button-pay-submit-${s.id}`}>
        <span className={cn(mut.isPending && 'opacity-70')}>{mut.isPending ? 'Saqlanmoqda…' : sent ? 'Qayta yuborish' : 'To‘lovni qabul qilish'}</span>
      </PrimaryBtn>
    </div>
  );
}
