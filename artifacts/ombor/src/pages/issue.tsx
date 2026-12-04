import { useEffect, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { Factory, Banknote, ArrowLeftRight, MapPin, Users } from 'lucide-react';
import {
  useGetOmborAppMe, getGetOmborAppMeQueryKey,
  useGetOmborAppProductionOptions, getGetOmborAppProductionOptionsQueryKey,
  useGetOmborAppProductionOutputInfo, getGetOmborAppProductionOutputInfoQueryKey,
  useIssueOmborAppProductionOrder, useCancelOmborAppProductionOrder,
  getGetOmborAppStockQueryKey, getGetOmborAppMovementsQueryKey,
  type OmborAppProductionIssueInput, type OmborAppProductionCancelInput, type OmborAppProductionOrderResult,
} from '@workspace/api-client-react';
import { useStock } from '@/hooks/use-stock';
import { Panel, SectionLabel, ListSkeleton, Empty, InlineError } from '@/components/ui-bits';
import { NumField, PrimaryBtn, ErrorNote, Done, StickyBar } from '@/components/write-bits';
import { fmtNum, qtyText } from '@/lib/format';
import { newOpId, cleanDecimal, moveErrorText, errBody, isDefiniteReject } from '@/lib/write';
import { haptic } from '@/lib/telegram';
import { cn } from '@/lib/utils';
import {
  AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription,
  AlertDialogFooter, AlertDialogCancel, AlertDialogAction,
} from '@/components/ui/alert-dialog';

type Step = 'purpose' | 'output' | 'stock' | 'reason' | 'line' | 'amount' | 'review';
const EPS = 0.0005;

/** «Chiqim» → xom ashyo / yarim tayyor: maqsad → (ishlab chiqarish) → bo'lim. Bot oqimi bilan bir xil. */
export default function IssuePage() {
  const params = new URLSearchParams(useSearch());
  const whId = Number(params.get('wh'));
  const productId = Number(params.get('p'));
  if (!(whId > 0) || !(productId > 0)) return <Empty title="Mahsulot tanlanmagan" />;
  return <IssueFlow key={whId + ':' + productId} whId={whId} productId={productId} />;
}

function IssueFlow({ whId, productId }: { whId: number; productId: number }) {
  const [, navigate] = useLocation();
  const qc = useQueryClient();
  const me = useGetOmborAppMe({ query: { queryKey: getGetOmborAppMeQueryKey(), staleTime: 5 * 60_000 } });
  const stock = useStock();
  const opts = useGetOmborAppProductionOptions({ productId },
    { query: { queryKey: getGetOmborAppProductionOptionsQueryKey({ productId }), staleTime: 60_000 } });

  const [step, setStep] = useState<Step>('purpose');
  const [outputId, setOutputId] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [lineId, setLineId] = useState<number | null>(null);
  const [qty, setQty] = useState('');
  const [kg, setKg] = useState('');
  const [opId, setOpId] = useState(newOpId);
  const [confirming, setConfirming] = useState(false);
  const [armed, setArmed] = useState(false);
  const [result, setResult] = useState<OmborAppProductionOrderResult | null>(null);
  // Natijasi noma'lum yuborilgan so'rov: faqat aynan shu payload qayta yuboriladi.
  const [sentIssue, setSentIssue] = useState<OmborAppProductionIssueInput | null>(null);
  const [sentCancel, setSentCancel] = useState<OmborAppProductionCancelInput | null>(null);
  const issue = useIssueOmborAppProductionOrder();
  const cancel = useCancelOmborAppProductionOrder();
  const locked = sentIssue != null || sentCancel != null;

  useEffect(() => {
    if (!confirming) { setArmed(false); return; }
    const t = window.setTimeout(() => setArmed(true), 700);
    return () => window.clearTimeout(t);
  }, [confirming]);

  const info = useGetOmborAppProductionOutputInfo({ outputId: outputId ?? 0 },
    { query: { queryKey: getGetOmborAppProductionOutputInfoQueryKey({ outputId: outputId ?? 0 }), enabled: outputId != null, staleTime: 0 } });

  const loc = stock.data?.locations.find((l) => l.id === whId);
  const row = stock.data?.rows.find((r) => r.warehouseId === whId && r.productId === productId);
  const product = opts.data?.product;
  const isKg = product?.unitType === 'kg';
  const output = opts.data?.outputs.find((o) => o.id === outputId) ?? null;
  const line = opts.data?.lines.find((l) => l.id === lineId) ?? null;
  const hasStock = (info.data?.total ?? 0) > 0;

  // Bo'lim tanlashgacha bo'lgan o'zgarish — yangi amal ID (qulf yo'q paytda).
  const fresh = () => { if (!locked) { setOpId(newOpId()); issue.reset(); cancel.reset(); } };

  // Miqdor tekshiruvi
  const q = isKg ? cleanDecimal(qty, 0) : cleanDecimal(qty, 3);
  const w = isKg ? cleanDecimal(kg, 4) : '';
  const availQ = row?.quantity ?? 0;
  const availKg = row?.weightKg ?? 0;
  let qErr: string | undefined;
  let wErr: string | undefined;
  if (q === null) qErr = isKg ? 'Qop soni butun son' : 'Ko‘pi bilan 3 kasr xona';
  if (isKg && w === null) wErr = 'Ko‘pi bilan 4 kasr xona (0.1 g)';
  if (!qErr && Number(q || 0) > availQ + EPS) qErr = `Qoldiqdan ko‘p (bor: ${fmtNum(availQ)})`;
  if (isKg && !wErr && Number(w || 0) > availKg + EPS) wErr = `Qoldiqdan ko‘p (bor: ${fmtNum(availKg, 4)} kg)`;
  const amountOk = !qErr && !wErr && (isKg ? Number(w || 0) > 0 : Number(q || 0) > 0);
  const amountText = isKg ? `${fmtNum(Number(w || 0), 4)} kg · ${fmtNum(Number(q || 0), 0)} qop` : `${fmtNum(Number(q || 0))} dona`;

  const after = () => {
    void qc.invalidateQueries({ queryKey: getGetOmborAppStockQueryKey() });
    void qc.invalidateQueries({ queryKey: getGetOmborAppMovementsQueryKey().slice(0, 1) });
  };

  const doIssue = () => {
    if (issue.isPending || !output || !line) return;
    const payload: OmborAppProductionIssueInput = sentIssue ?? {
      clientOpId: opId, componentId: productId, outputId: output.id, sourceWarehouseId: whId, lineId: line.id,
      weightKg: isKg ? w || null : null, bags: isKg ? Number(q || 0) : 0, quantity: isKg ? null : q || null,
      reasonNote: hasStock ? reason.trim() : null,
    };
    setSentIssue(payload);
    issue.mutate({ data: payload }, {
      onError: (e) => { if (isDefiniteReject(errBody(e).status)) setSentIssue(null); },
      onSuccess: (r) => { setSentIssue(null); setResult(r); after(); },
    });
  };
  const doCancel = () => {
    if (cancel.isPending || !output) return;
    haptic();
    const payload: OmborAppProductionCancelInput = sentCancel ?? {
      clientOpId: opId, componentId: productId, outputId: output.id, sourceWarehouseId: whId,
    };
    setSentCancel(payload);
    cancel.mutate({ data: payload }, {
      onError: (e) => { if (isDefiniteReject(errBody(e).status)) setSentCancel(null); },
      onSuccess: (r) => { setSentCancel(null); setResult(r); },
    });
  };

  if (opts.isPending || stock.isPending) return <div className="screen"><ListSkeleton rows={4} /></div>;
  if (opts.isError) return <InlineError onRetry={() => opts.refetch()} retrying={opts.isFetching} />;
  if (stock.isError) return <InlineError onRetry={() => stock.refetch()} retrying={stock.isFetching} />;
  if (!product) return <Empty title="Mahsulot topilmadi" />;

  if (result) {
    const cancelled = result.status === 'CANCELLED';
    return (
      <Done title={result.replayed ? 'Bu amal avval saqlangan' : cancelled ? 'Chiqim yakunlandi' : 'Bo‘limga berildi'}
        body={cancelled ? <>Ombor o'zgarmadi. Topshiriq #{result.orderId} bekor qilindi.</> : <>
          Topshiriq #{result.orderId}<div className="mt-1 text-[12.5px]">{product.name} — {amountText}</div>
          <div className="text-[12.5px]">{loc?.name} → {line?.name}</div>
          <div className="text-[12.5px]">Reja: {output?.name}</div></>}>
        <Link href="/" className="flex h-12 items-center justify-center rounded-xl bg-primary text-[15px] font-bold text-primary-foreground" data-testid="link-actions-after">Amallarga qaytish</Link>
      </Done>
    );
  }

  const head = (
    <>
      <h1 className="px-1 pb-2 text-[22px] font-extrabold tracking-tight">Chiqim</h1>
      <div className="mb-3 rounded-xl border border-card-border bg-card px-3.5 py-2.5" data-testid="text-issue-product">
        <div className="text-[15.5px] font-bold leading-tight">{product.name}</div>
        <div className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
          <MapPin className="h-3.5 w-3.5" />{loc?.name ?? '#' + whId} · bor: <span className="num font-semibold text-foreground">{qtyText(product.unitType, availQ, availKg)}</span>
        </div>
      </div>
    </>
  );
  const back = (to: Step) => !locked && (
    <button type="button" onClick={() => { setStep(to); fresh(); }} className="mt-3 w-full py-2 text-[13.5px] font-semibold text-muted-foreground" data-testid="button-step-back">Ortga</button>
  );

  // 1) Maqsad
  if (step === 'purpose') {
    const P = opts.data!.purposes;
    const isAdmin = me.data?.role === 'admin' || me.data?.role === 'omborchi';
    const items = [
      P.includes('PRODUCTION') && { key: 'p', title: 'Ishlab chiqarish', sub: 'Bo‘limga berish', Icon: Factory,
        go: () => setStep('output') },
      P.includes('SALE') && { key: 's', title: 'Sotuv', sub: isAdmin ? 'Savdo bo‘limida rasmiylashtiriladi' : 'Savdo uchun ruxsat yo‘q', Icon: Banknote,
        go: () => isAdmin && navigate('/savdo/yangi') },
      P.includes('TRANSFER') && { key: 't', title: 'Transfer', sub: 'Boshqa joyga o‘tkazish', Icon: ArrowLeftRight,
        go: () => navigate('/amal/otkazish?from=' + whId + '&p=' + productId) },
    ].filter(Boolean) as Array<{ key: string; title: string; sub: string; Icon: typeof Factory; go: () => void }>;
    return (
      <div className="screen">
        {head}
        <SectionLabel>Chiqim maqsadi?</SectionLabel>
        {items.length === 0 ? <Empty title="Mahsulot faol emas" hint="Chiqim qilinmaydi." /> : (
          <div className="space-y-2">
            {items.map(({ key, title, sub, Icon, go }) => (
              <button key={key} type="button" data-testid={'purpose-' + key} onClick={() => { haptic(); go(); }}
                className="rise flex w-full items-center gap-3.5 rounded-xl border border-card-border bg-card px-4 py-3.5 text-left active:bg-muted/70">
                <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><Icon className="h-5 w-5" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[16px] font-bold">{title}</span>
                  <span className="block text-[12.5px] text-muted-foreground">{sub}</span>
                </span>
              </button>
            ))}
          </div>
        )}
        <button type="button" onClick={() => window.history.back()} data-testid="button-purpose-back"
          className="mt-3 w-full py-2 text-[13.5px] font-semibold text-muted-foreground">Ortga — savatga qaytish</button>
      </div>
    );
  }

  // 2) Nima ishlab chiqariladi
  if (step === 'output') {
    const outs = opts.data!.outputs;
    return (
      <div className="screen">
        {head}
        <SectionLabel right={outs.length + ' ta'}>Nima ishlab chiqarishni reja qilyapsiz?</SectionLabel>
        {outs.length === 0 ? <Empty title="Retseptda yo'q" hint="Bu xom ashyo hech bir mahsulot retseptida yo'q. Admin retseptni kiritsin." /> : (
          <Panel>
            {outs.map((o) => (
              <button key={o.id} type="button" data-testid={'output-' + o.id}
                onClick={() => { haptic(); setOutputId(o.id); setReason(''); setLineId(null); fresh(); setStep('stock'); }}
                className="flex w-full items-center gap-3 px-3.5 py-3 text-left active:bg-muted/70">
                <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{o.name}</span>
              </button>
            ))}
          </Panel>
        )}
        {back('purpose')}
      </div>
    );
  }

  // 3) Tanlangan mahsulot qayerda qancha
  if (step === 'stock') {
    if (info.isPending) return <div className="screen">{head}<ListSkeleton rows={3} /></div>;
    if (info.isError) return <InlineError onRetry={() => info.refetch()} retrying={info.isFetching} />;
    const d = info.data!;
    const u = d.unit === 'kg' ? 'kg' : 'dona';
    return (
      <div className="screen">
        {head}
        <SectionLabel right={hasStock ? `jami ${fmtNum(d.total)} ${u}` : undefined}>{output?.name} — qayerda qancha</SectionLabel>
        {!hasStock ? (
          <div className="rounded-xl border border-card-border bg-card px-3.5 py-3 text-[14px]" data-testid="text-no-output-stock">
            Omborlarda bu mahsulot yo'q. Bo'lim tanlashga o'tasiz.
          </div>
        ) : (
          <Panel>
            {d.rows.map((r) => (
              <div key={r.warehouseId} className="flex items-center gap-3 px-3.5 py-2.5">
                <span className="min-w-0 flex-1 truncate text-[14.5px] font-semibold">{r.warehouse}</span>
                <span className="num text-[14px] font-semibold">{fmtNum(d.unit === 'kg' ? r.weightKg : r.quantity)} {u}</span>
              </div>
            ))}
          </Panel>
        )}
        {hasStock && <p className="mt-2 px-1 text-[12px] text-muted-foreground">DM-001 mashina va C-03 hisobga olinmagan.</p>}
        {(cancel.isError) && <div className="mt-3"><ErrorNote text={moveErrorText(cancel.error)} /></div>}
        {sentCancel && !cancel.isPending && (
          <p className="mt-2 px-1 text-[12.5px] text-muted-foreground">Javob kelmadi. Qayta yuboring — ikki marta yozilmaydi.</p>
        )}
        <StickyBar>
          {hasStock ? (
            <div className="flex gap-2">
              <div className="flex-1"><PrimaryBtn tone="muted" testId="button-finish-issue" onClick={doCancel} disabled={cancel.isPending}>
                {cancel.isPending ? 'Saqlanmoqda...' : sentCancel ? 'Qayta yuborish' : 'Chiqimni yakunlash'}</PrimaryBtn></div>
              {!sentCancel && <div className="flex-1"><PrimaryBtn testId="button-go-line" onClick={() => { haptic(); setStep('reason'); }} disabled={cancel.isPending}>Bo'lim tanlashga o'tish</PrimaryBtn></div>}
            </div>
          ) : (
            <PrimaryBtn testId="button-go-line" onClick={() => { haptic(); setStep('line'); }}>Bo'lim tanlashga o'tish</PrimaryBtn>
          )}
        </StickyBar>
        {!sentCancel && back('output')}
      </div>
    );
  }

  // 4) Sabab (mahsulot bor bo'lsa majburiy)
  if (step === 'reason') {
    const ok = reason.trim().length >= 3;
    return (
      <div className="screen">
        {head}
        <SectionLabel>Sabab</SectionLabel>
        <label className="block">
          <span className="mb-1.5 block px-1 text-[13.5px] font-semibold">
            Nega {output?.name} omborda bor bo'la turib yana ishlab chiqarishga chiqaryapsiz?
          </span>
          <textarea value={reason} onChange={(e) => { setReason(e.target.value.slice(0, 500)); fresh(); }} rows={4}
            data-testid="input-reason" placeholder="Sababni yozing (majburiy)"
            className="w-full rounded-xl border border-input bg-card px-3.5 py-3 text-[16px] outline-none focus:border-primary focus:ring-2 focus:ring-primary/20" />
        </label>
        <StickyBar>
          <PrimaryBtn testId="button-reason-next" disabled={!ok} onClick={() => { haptic(); setStep('line'); }}>Bo'lim tanlashga o'tish</PrimaryBtn>
        </StickyBar>
        {back('stock')}
      </div>
    );
  }

  // 5) Bo'lim
  if (step === 'line') {
    const lines = opts.data!.lines;
    const d = info.data;
    return (
      <div className="screen">
        {head}
        {d && d.recipe.length > 0 && (
          <div className="mb-1 rounded-xl border border-card-border bg-card px-3.5 py-2.5 text-[12.5px] text-muted-foreground" data-testid="text-recipe">
            <div className="mb-0.5 font-semibold text-foreground">Retsept — {output?.name}</div>
            {d.recipe.map((r) => <div key={r.name}>{r.name}: <span className="num">{fmtNum(r.qtyPerUnit, 4)} {r.unit}</span> / 1 {d.unit === 'kg' ? 'kg' : 'dona'}</div>)}
          </div>
        )}
        <SectionLabel right={lines.length + ' ta'}>Qaysi bo'limga?</SectionLabel>
        {lines.length === 0 ? <Empty title="Xodim biriktirilgan bo'lim yo'q" hint="Ombor o'zgarmadi." /> : (
          <Panel>
            {lines.map((l) => (
              <button key={l.id} type="button" data-testid={'line-' + l.id}
                onClick={() => { haptic(); setLineId(l.id); fresh(); setStep('amount'); }}
                className="flex w-full items-center gap-3 px-3.5 py-3 text-left active:bg-muted/70">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-semibold">{l.name}</span>
                  <span className="flex items-center gap-1 truncate text-[12px] text-muted-foreground"><Users className="h-3 w-3 shrink-0" />{l.workers.join(', ')}</span>
                </span>
              </button>
            ))}
          </Panel>
        )}
        {back(hasStock ? 'reason' : 'stock')}
      </div>
    );
  }

  // 6) Miqdor
  if (step === 'amount') {
    return (
      <div className="screen">
        {head}
        <SectionLabel>Qancha beriladi?</SectionLabel>
        <div className={cn('grid gap-2.5', isKg && 'grid-cols-2')}>
          {isKg && <NumField label="Og'irlik" unit="kg" value={kg} onChange={(v) => { setKg(v); fresh(); }} testId="input-kg" invalid={!!wErr} hint={wErr} />}
          <NumField label={isKg ? 'Qop' : 'Dona'} unit={isKg ? 'qop' : 'dona'} value={qty} onChange={(v) => { setQty(v); fresh(); }}
            decimal={!isKg} testId="input-qty" invalid={!!qErr} hint={qErr ?? (isKg ? 'yo‘q bo‘lsa 0' : undefined)} />
        </div>
        <StickyBar>
          <PrimaryBtn testId="button-amount-next" disabled={!amountOk} onClick={() => { haptic(); setStep('review'); }}>Davom etish</PrimaryBtn>
        </StickyBar>
        {back('line')}
      </div>
    );
  }

  // 7) Tekshirish + tasdiqlash oynasi
  const summary = (
    <div className="divide-y divide-border rounded-xl border border-border text-[14px]">
      {[
        ['Mahsulot', `${product.name} — ${amountText}`],
        ['Qayerdan', loc?.name ?? ''],
        ["Bo'lim", line?.name ?? ''],
        ['Reja', output?.name ?? ''],
        ...(hasStock ? [['Sabab', reason.trim()]] : []),
      ].map(([k, v]) => (
        <div key={k} className="flex gap-3 px-3 py-2"><span className="w-20 shrink-0 text-muted-foreground">{k}</span><span className="min-w-0 flex-1 font-semibold">{v}</span></div>
      ))}
    </div>
  );
  return (
    <div className="screen">
      {head}
      <SectionLabel>Tekshiring</SectionLabel>
      <div className="rounded-xl bg-card">{summary}</div>
      {issue.isError && <div className="mt-3"><ErrorNote text={moveErrorText(issue.error)} /></div>}
      {sentIssue && !issue.isPending && (
        <p className="mt-2 px-1 text-[12.5px] text-muted-foreground" data-testid="text-locked">
          Javob kelmadi — yozilgan bo'lishi mumkin. Qayta yuboring: ikki marta yozilmaydi.
        </p>
      )}
      <StickyBar>
        <div className="flex gap-2">
          {!locked && <div className="w-28"><PrimaryBtn tone="muted" testId="button-back-review" onClick={() => setStep('amount')}>Ortga</PrimaryBtn></div>}
          <PrimaryBtn testId="button-submit" disabled={issue.isPending}
            onClick={() => { if (locked) doIssue(); else { haptic(); setConfirming(true); } }}>
            {issue.isPending ? 'Saqlanmoqda...' : locked ? 'Qayta yuborish' : 'Saqlash'}
          </PrimaryBtn>
        </div>
      </StickyBar>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent className="max-w-[440px] rounded-2xl" data-testid="dialog-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Bo'limga berishni tasdiqlaysizmi?</AlertDialogTitle>
            <AlertDialogDescription>Ombordan chiqim va bo'limga kirim bo'ladi.</AlertDialogDescription>
          </AlertDialogHeader>
          {summary}
          <AlertDialogFooter className="flex-row gap-2 sm:space-x-0">
            <AlertDialogCancel className="mt-0 h-12 flex-1 rounded-xl" data-testid="button-confirm-cancel">Bekor</AlertDialogCancel>
            <AlertDialogAction className="h-12 flex-1 rounded-xl font-bold" data-testid="button-confirm-ok" disabled={!armed}
              onClick={(e) => { if (!armed) { e.preventDefault(); return; } setConfirming(false); doIssue(); }}>Tasdiqlash</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

