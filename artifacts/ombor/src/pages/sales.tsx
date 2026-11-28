import { useState } from 'react';
import { Link, useParams } from 'wouter';
import { Plus, Wallet, X } from 'lucide-react';
import {
  useGetOmborAppSales, getGetOmborAppSalesQueryKey, useGetOmborAppSale, getGetOmborAppSaleQueryKey,
  useGetOmborAppSaleCustomers, getGetOmborAppSaleCustomersQueryKey, type GetOmborAppSalesPeriod,
} from '@workspace/api-client-react';
import { Panel, SectionLabel, ListSkeleton, Empty, InlineError, RefreshBtn, RowLink } from '@/components/ui-bits';
import { fmtNum, tashkent, tashkentDay } from '@/lib/format';
import { money, paymentLabel, statusLabel, loadPendingSale } from '@/lib/sale';
import { cn } from '@/lib/utils';

const statusTone: Record<string, string> = {
  paid: 'bg-primary/10 text-primary', pending: 'bg-destructive/10 text-destructive', partial: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
};

export function StatusTag({ s }: { s: string }) {
  return <span className={cn('rounded px-1.5 py-[1px] text-[10.5px] font-bold uppercase', statusTone[s] ?? 'bg-muted text-muted-foreground')}>{statusLabel[s] ?? s}</span>;
}

/** Savdolar: bugun / 7 kun, mijoz bo'yicha filtr. */
export default function SalesPage() {
  const [period, setPeriod] = useState<GetOmborAppSalesPeriod>('today');
  const [customerId, setCustomerId] = useState<number | null>(null);
  const params = { period, ...(customerId ? { customerId } : {}) };
  const q = useGetOmborAppSales(params, { query: { queryKey: getGetOmborAppSalesQueryKey(params), staleTime: 30_000 } });
  const customers = useGetOmborAppSaleCustomers(undefined, { query: { queryKey: getGetOmborAppSaleCustomersQueryKey(), staleTime: 60_000 } });
  const rows = q.data ?? [];
  const pending = loadPendingSale();
  const sum = (cur: string, f: 'totalAmount' | 'debtAmount') =>
    rows.filter((r) => r.currency === cur).reduce((s, r) => s + r[f], 0);
  const curs = [...new Set(rows.map((r) => r.currency))];

  return (
    <div className="screen">
      <div className="flex items-start justify-between px-1 pb-3">
        <div>
          <h1 className="text-[22px] font-extrabold tracking-tight">Savdo</h1>
          <p className="text-[12.5px] text-muted-foreground">Savdo, savdolar ro‘yxati va nasiyalar</p>
        </div>
        <RefreshBtn onClick={() => q.refetch()} spinning={q.isFetching} />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Link href="/savdo/yangi" data-testid="link-new-sale"
          className="flex h-12 items-center justify-center gap-2 rounded-xl bg-primary text-[15px] font-bold text-primary-foreground active:scale-[.98]">
          <Plus className="h-5 w-5" />{pending ? 'Tugallanmagan savdo' : 'Yangi savdo'}
        </Link>
        <Link href="/savdo/nasiya" data-testid="link-debts"
          className="flex h-12 items-center justify-center gap-2 rounded-xl border border-border bg-card text-[15px] font-bold active:scale-[.98]">
          <Wallet className="h-5 w-5" />Nasiyalar
        </Link>
      </div>

      <div className="mt-3 flex gap-2">
        {(['today', 'week'] as const).map((p) => (
          <button key={p} type="button" onClick={() => setPeriod(p)} data-testid={`filter-${p}`}
            className={cn('h-9 rounded-full border px-4 text-[13px] font-semibold', period === p ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-card')}>
            {p === 'today' ? 'Bugun' : '7 kun'}
          </button>
        ))}
        <div className="relative flex-1">
          <select value={customerId ?? ''} onChange={(e) => setCustomerId(e.target.value ? Number(e.target.value) : null)}
            data-testid="select-customer-filter"
            className="h-9 w-full appearance-none rounded-full border border-border bg-card pl-3 pr-8 text-[13px] font-semibold">
            <option value="">Barcha mijozlar</option>
            {(customers.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          {customerId && (
            <button type="button" onClick={() => setCustomerId(null)} aria-label="Filtrni olib tashlash"
              className="absolute right-1.5 top-1.5 grid h-6 w-6 place-items-center rounded-full bg-muted"><X className="h-3.5 w-3.5" /></button>
          )}
        </div>
      </div>

      {curs.length > 0 && (
        <div className="mt-3 grid grid-cols-2 gap-2" data-testid="panel-sales-totals">
          {curs.map((c) => (
            <div key={c} className="rounded-xl border border-card-border bg-card px-3 py-2">
              <div className="text-[11px] font-semibold uppercase text-muted-foreground">Jami {c}</div>
              <div className="num text-[16px] font-bold">{money(sum(c, 'totalAmount'), c)}</div>
              {sum(c, 'debtAmount') > 0 && <div className="num text-[12px] text-destructive">nasiya {money(sum(c, 'debtAmount'), c)}</div>}
            </div>
          ))}
        </div>
      )}

      <SectionLabel right={q.data ? `${rows.length} ta` : undefined}>{period === 'today' ? 'Bugungi savdolar' : 'Oxirgi 7 kun'}</SectionLabel>
      {q.isPending ? <ListSkeleton /> : q.isError ? <InlineError onRetry={() => q.refetch()} retrying={q.isFetching} /> :
        rows.length === 0 ? <Empty title="Savdo yo‘q" hint={period === 'today' ? 'Bugun hali savdo qilinmagan' : undefined} /> : (
          <Panel>
            {rows.map((s, i) => (
              <RowLink key={s.id} href={`/savdo/${s.id}`} i={i} testId={`row-sale-${s.id}`}>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-[15px] font-semibold">{s.customerName}</span>
                    <StatusTag s={s.status} />
                  </div>
                  <div className="text-[12px] text-muted-foreground">
                    #{s.id} · {period === 'today' ? tashkent(s.createdAt, false) : tashkent(s.createdAt)} · {s.itemCount} ta · {paymentLabel[s.paymentType] ?? s.paymentType}
                  </div>
                </div>
                <div className="text-right">
                  <div className="num text-[15px] font-bold">{money(s.totalAmount, s.currency)}</div>
                  {s.debtAmount > 0 && <div className="num text-[12px] text-destructive">−{money(s.debtAmount, s.currency)}</div>}
                </div>
              </RowLink>
            ))}
          </Panel>
        )}
    </div>
  );
}

export function SaleDetailPage() {
  const { id } = useParams<{ id: string }>();
  const sid = Number(id);
  const q = useGetOmborAppSale(sid, { query: { queryKey: getGetOmborAppSaleQueryKey(sid), enabled: Number.isSafeInteger(sid) } });
  if (q.isPending) return <ListSkeleton rows={5} />;
  if (q.isError) return <InlineError onRetry={() => q.refetch()} retrying={q.isFetching} />;
  const s = q.data;
  return (
    <div className="screen">
      <div className="px-1 pb-3">
        <div className="flex items-center gap-2">
          <h1 className="text-[22px] font-extrabold tracking-tight">Savdo #{s.id}</h1>
          <StatusTag s={s.status} />
        </div>
        <p className="text-[12.5px] text-muted-foreground">{tashkentDay(s.createdAt)} {tashkent(s.createdAt, false)} · {paymentLabel[s.paymentType] ?? s.paymentType}</p>
      </div>
      <div className="rounded-xl border border-card-border bg-card px-3.5 py-3">
        <div className="text-[11px] font-semibold uppercase text-muted-foreground">Mijoz</div>
        <div className="text-[16px] font-bold" data-testid="text-detail-customer">{s.customerName}</div>
        {s.note && <div className="mt-1 text-[13px] text-muted-foreground">{s.note}</div>}
      </div>
      <SectionLabel right={`${s.items.length} ta`}>Mahsulotlar</SectionLabel>
      <Panel>
        {s.items.map((it, i) => (
          <div key={i} className="flex items-center gap-3 px-3.5 py-2.5" data-testid={`row-detail-item-${i}`}>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] font-semibold">{it.productName}</div>
              <div className="num text-[12px] text-muted-foreground">{fmtNum(it.quantity)} {it.saleType} × {money(it.unitPrice, it.currency)}</div>
            </div>
            <div className="num text-[15px] font-bold">{money(it.lineTotal, it.currency)}</div>
          </div>
        ))}
      </Panel>
      <div className="mt-3 space-y-1 rounded-xl border border-card-border bg-card px-3.5 py-3 text-[14px]">
        <div className="flex justify-between"><span>Jami</span><b className="num">{money(s.totalAmount, s.currency)}</b></div>
        <div className="flex justify-between"><span>To‘landi</span><span className="num">{money(s.paidAmount, s.currency)}</span></div>
        <div className="flex justify-between"><span>Nasiya</span><b className={cn('num', s.debtAmount > 0 && 'text-destructive')}>{money(s.debtAmount, s.currency)}</b></div>
      </div>
      {s.debtAmount > 0 && (
        <Link href={`/savdo/nasiya/${s.customerId}`} data-testid="link-pay-debt"
          className="mt-3 flex h-12 items-center justify-center rounded-xl bg-primary text-[15px] font-bold text-primary-foreground">
          To‘lov qabul qilish
        </Link>
      )}
    </div>
  );
}
