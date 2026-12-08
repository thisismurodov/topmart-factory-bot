import { useEffect, useMemo, useState } from 'react';
import { useParams, Link, useLocation, useSearch } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Trash2, Pencil, Container, MapPin } from 'lucide-react';
import {
  useGetOmborAppCatalog, getGetOmborAppCatalogQueryKey, useCreateOmborAppMovementBatch,
  getGetOmborAppStockQueryKey, getGetOmborAppMovementsQueryKey,
  type OmborAppLocation, type OmborAppMovementBatchResult, type OmborAppMovementBatchInput,
} from '@workspace/api-client-react';
import { useStock } from '@/hooks/use-stock';
import { SearchBox, Panel, SectionLabel, ListSkeleton, Empty, InlineError, TypeTag } from '@/components/ui-bits';
import { NumField, TextField, PrimaryBtn, ErrorNote, Done, StickyBar } from '@/components/write-bits';
import { fmtNum, norm, qtyText } from '@/lib/format';
import { moveSlug, moveTitle, newOpId, canReceive, canSend, cleanDecimal, moveErrorText, errBody, isDefiniteReject, isProductionKind, type MoveType } from '@/lib/write';
import { haptic } from '@/lib/telegram';
import {
  AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription,
  AlertDialogFooter, AlertDialogCancel, AlertDialogAction,
} from '@/components/ui/alert-dialog';
import { cn } from '@/lib/utils';

type Prod = { id: number; name: string; sku: string; unitType: string; productType: string; produced?: boolean };
type Line = { product: Prod; quantity: string; weightKg: string | null };
type Avail = { quantity: number; weightKg: number };

const EPS = 0.0005;

/** Savat qoralamasi: Mini App boshqa sahifaga o'tsa (masalan, xom ashyo chiqimi maqsadi) yoki
 *  qayta yuklansa ham savat yo'qolmasin. Faqat shu Telegram oynasi uchun (sessionStorage). */
type Draft = { fromId: number | null; toId: number | null; lines: Line[]; note: string };
const draftKey = (t: MoveType) => 'ombor-move-draft:' + t;
function loadDraft(t: MoveType): Draft | null {
  try {
    const raw = sessionStorage.getItem(draftKey(t));
    const d = raw ? (JSON.parse(raw) as Draft) : null;
    return d && Array.isArray(d.lines) ? d : null;
  } catch { return null; }
}
function saveDraft(t: MoveType, d: Draft) {
  try {
    if (d.lines.length === 0 && d.fromId == null && d.toId == null) sessionStorage.removeItem(draftKey(t));
    else sessionStorage.setItem(draftKey(t), JSON.stringify(d));
  } catch { /* ignore */ }
}
const clearDraft = (t: MoveType) => { try { sessionStorage.removeItem(draftKey(t)); } catch { /* ignore */ } };
const kindToType: Record<string, string> = { RAW_MATERIAL: 'raw', SEMI_FINISHED: 'pre-finished' };

export default function MovePage() {
  const { type: slug } = useParams<{ type: string }>();
  const type = moveSlug[slug ?? ''] as MoveType | undefined;
  if (!type) return <Empty title="Amal topilmadi" />;
  return <MoveFlow key={type} type={type} />;
}

function MoveFlow({ type }: { type: MoveType }) {
  const stock = useStock();
  const catalog = useGetOmborAppCatalog({ query: { queryKey: getGetOmborAppCatalogQueryKey(), staleTime: 5 * 60_000, enabled: type === 'IN' } });
  const qc = useQueryClient();
  const needFrom = type !== 'IN';
  const needTo = type !== 'OUT';
  const [, navigate] = useLocation();
  // «Chiqim → Transfer» dan kelganda manba joy oldindan tanlangan bo'ladi.
  const search = new URLSearchParams(useSearch());
  const preFrom = type === 'TRANSFER' ? Number(search.get('from')) : 0;
  const preProduct = type === 'TRANSFER' ? Number(search.get('p')) : 0;
  // Qoralama tiklanadi; «Chiqim → Transfer» boshqa joydan kelsa — o'sha joy uchun yangi savat.
  const [draft] = useState(() => {
    const d = loadDraft(type);
    return d && (!(preFrom > 0) || d.fromId === preFrom) ? d : null;
  });
  const [fromId, setFromId] = useState<number | null>(preFrom > 0 ? preFrom : draft?.fromId ?? null);
  const [toId, setToId] = useState<number | null>(draft?.toId ?? null);
  const [lines, setLines] = useState<Line[]>(draft?.lines ?? []);
  const [editing, setEditing] = useState<Prod | null>(null);
  const [term, setTerm] = useState('');
  const [note, setNote] = useState(draft?.note ?? '');
  useEffect(() => { saveDraft(type, { fromId, toId, lines, note }); }, [type, fromId, toId, lines, note]);
  const [review, setReview] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // iOS/Telegram'da «Saqlash»ga bosilgan o'sha teginish ochilgan oynadagi «Tasdiqlash»ga ham
  // tushib ketishi mumkin. Shuning uchun tasdiqlash tugmasi oyna ochilgach biroz kutib yoqiladi.
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!confirming) { setArmed(false); return; }
    const t = window.setTimeout(() => setArmed(true), 700);
    return () => window.clearTimeout(t);
  }, [confirming]);
  const [opId, setOpId] = useState(newOpId);
  const [result, setResult] = useState<OmborAppMovementBatchResult | null>(null);
  // Yuborilgan savat (aynan o'sha ID + tarkib). Natijasi aniq bo'lmaguncha (javob kelmagan,
  // tarmoq/server xatosi) savat QULFLANADI: faqat shu payload'ni qayta yuborish mumkin.
  // Aks holda yozilib bo'lgan savat tahrirlanib, yangi ID bilan ikkinchi marta yozilardi.
  const [sent, setSent] = useState<OmborAppMovementBatchInput | null>(null);
  const mut = useCreateOmborAppMovementBatch();
  const locked = sent != null;

  // Savat o'zgarsa — yangi amal ID (faqat qulf yo'q paytda; qulflanganda tahrir yopiq).
  const changeLines = (f: (l: Line[]) => Line[]) => { if (locked) return; setLines(f); setOpId(newOpId()); mut.reset(); };

  const locs = stock.data?.locations ?? [];
  const from = locs.find((l) => l.id === fromId) ?? null;
  const to = locs.find((l) => l.id === toId) ?? null;

  const availAt = (wid: number | null) => {
    const m = new Map<number, Avail>();
    if (wid == null) return m;
    for (const r of stock.data?.rows ?? []) if (r.warehouseId === wid) m.set(r.productId, { quantity: r.quantity, weightKg: r.weightKg });
    return m;
  };
  const srcAvail = useMemo(() => availAt(fromId), [stock.data, fromId]); // eslint-disable-line react-hooks/exhaustive-deps
  const dstAvail = useMemo(() => availAt(toId), [stock.data, toId]); // eslint-disable-line react-hooks/exhaustive-deps

  const candidates: Prod[] = useMemo(() => {
    if (type === 'IN') {
      return (catalog.data?.products ?? []).map((p) => ({ id: p.id, name: p.name, sku: p.sku, unitType: p.unitType,
        productType: kindToType[p.productKind ?? ''] ?? 'finished', produced: p.producedInDepartment }));
    }
    const seen = new Map<number, Prod>();
    for (const r of stock.data?.rows ?? []) if (r.warehouseId === fromId) seen.set(r.productId, { id: r.productId, name: r.productName, sku: r.sku, unitType: r.unitType, productType: r.productType });
    return [...seen.values()];
  }, [type, catalog.data, stock.data, fromId]);

  const t = norm(term);
  const shown = useMemo(() => {
    const list = t ? candidates.filter((p) => norm(p.name).includes(t) || norm(p.sku).includes(t)) : candidates;
    // Kirimda: avval shu joyda turganlar.
    return [...list].sort((a, b) => (type === 'IN' ? Number(dstAvail.has(b.id)) - Number(dstAvail.has(a.id)) : 0) || a.name.localeCompare(b.name)).slice(0, 60);
  }, [candidates, t, type, dstAvail]);

  const producedLines = lines.filter((l) => l.product.produced);
  const reset = () => { setLines([]); setOpId(newOpId()); setResult(null); setReview(false); setNote(''); setSent(null); mut.reset(); };

  // «Chiqim → Transfer» dan tanlangan mahsulot: savat ochilganda miqdor oynasi darrov chiqadi.
  const [prePicked, setPrePicked] = useState(false);
  useEffect(() => {
    if (prePicked || !(preProduct > 0) || !stock.data) return;
    setPrePicked(true);
    const p = candidates.find((c) => c.id === preProduct);
    if (p && !lines.some((l) => l.product.id === p.id)) setEditing(p);
  }, [prePicked, preProduct, stock.data, candidates, lines]);

  const submit = () => {
    if (mut.isPending) return;
    haptic();
    const payload: OmborAppMovementBatchInput = sent ?? {
      clientOpId: opId, type, fromWarehouseId: needFrom ? fromId : null, toWarehouseId: needTo ? toId : null,
      note: note.trim() || undefined,
      lines: lines.map((l) => ({ productId: l.product.id, quantity: l.quantity, weightKg: l.weightKg })),
    };
    setSent(payload);
    mut.mutate({ data: payload }, {
      // Server aniq rad etdi (tranzaksiya qaytarildi — hech narsa yozilmagan) → tahrir ochiladi.
      onError: (e) => { if (isDefiniteReject(errBody(e).status)) setSent(null); },
      onSuccess: (r) => {
        setSent(null);
        setResult(r);
        clearDraft(type);
        void qc.invalidateQueries({ queryKey: getGetOmborAppStockQueryKey() });
        void qc.invalidateQueries({ queryKey: getGetOmborAppMovementsQueryKey().slice(0, 1) });
      },
    });
  };

  if (stock.isPending) return <div className="screen"><ListSkeleton /></div>;
  if (stock.isError) return <InlineError onRetry={() => stock.refetch()} retrying={stock.isFetching} />;

  if (result) {
    return (
      <Done title={moveTitle[type] + ' saqlandi'} body={<>
        {result.movements.length} ta qator yozildi{result.replayed && <> (avval saqlangan — qayta yozilmadi)</>}
        <div className="mt-1 text-[12.5px]">{needFrom && from?.name}{needFrom && needTo && ' \u2192 '}{needTo && to?.name}</div>
      </>}>
        <PrimaryBtn testId="button-new-basket" onClick={reset}>Yana {moveTitle[type].toLowerCase()}</PrimaryBtn>
        <Link href="/" className="flex h-12 items-center justify-center rounded-xl border border-border bg-card text-[15px] font-bold" data-testid="link-actions-after">Amallarga qaytish</Link>
      </Done>
    );
  }

  // 1) Joy tanlash
  if ((needFrom && !from) || (needTo && !to)) {
    const pickingFrom = needFrom && !from;
    const allowed = locs.filter((l) => (pickingFrom ? canSend(l) && l.productCount > 0 : canReceive(l)) && l.id !== fromId);
    return (
      <div className="screen">
        <Header type={type} />
        {from && <Picked label="Qayerdan" loc={from} onChange={() => { setFromId(null); setToId(null); changeLines(() => []); }} />}
        <LocationPicker key={pickingFrom ? 'from' : 'to'} title={pickingFrom ? 'Qayerdan?' : 'Qayerga?'} locs={allowed}
          onPick={(id) => { haptic(); pickingFrom ? setFromId(id) : setToId(id); }} />
      </div>
    );
  }

  const locLine = (
    <div className="mb-3 flex items-center gap-2 rounded-xl border border-card-border bg-card px-3.5 py-2.5 text-[14px]" data-testid="text-route">
      <MapPin className="h-4 w-4 shrink-0 text-primary" />
      <span className="min-w-0 flex-1 truncate font-semibold">
        {from?.name}{from && to && <ArrowRight className="mx-1 inline h-3.5 w-3.5 text-muted-foreground" />}{to?.name}
      </span>
      {!locked && (
        <button type="button" className="text-[13px] font-semibold text-primary" data-testid="button-change-location"
          onClick={() => { setFromId(null); setToId(null); changeLines(() => []); setReview(false); }}>O'zgartirish</button>
      )}
    </div>
  );

  const errInfo = mut.isError ? errBody(mut.error) : null;
  const badLine = errInfo?.body.lineIndex ?? null;

  // 3) Tasdiqlash
  if (review) {
    return (
      <div className="screen">
        <Header type={type} />
        {locLine}
        <SectionLabel right={lines.length + ' qator'}>Tekshiring</SectionLabel>
        <Panel>
          {lines.map((l, i) => (
            <div key={l.product.id} className={cn('flex items-center gap-3 px-3.5 py-2.5', badLine === i && 'bg-destructive/5')} data-testid={'review-line-' + i}>
              <span className="min-w-0 flex-1 truncate text-[14.5px] font-semibold">{l.product.name}</span>
              <span className="num text-[14px] font-semibold">{lineText(l)}</span>
            </div>
          ))}
        </Panel>
        {locked ? (
          sent?.note ? <p className="mt-3 px-1 text-[13px] text-muted-foreground">Izoh: {sent.note}</p> : null
        ) : (
          <div className="mt-3"><TextField label="Izoh (ixtiyoriy)" value={note} onChange={(v) => { setNote(v.slice(0, 300)); setOpId(newOpId()); mut.reset(); }} testId="input-note" /></div>
        )}
        {mut.isError && <div className="mt-3"><ErrorNote text={(badLine != null ? `${badLine + 1}-qator: ` : '') + moveErrorText(mut.error)} /></div>}
        {locked && !mut.isPending && (
          <p className="mt-2 px-1 text-[12.5px] text-muted-foreground" data-testid="text-locked">
            Javob kelmadi — savat yozilgan bo'lishi mumkin. Shu savatni qayta yuboring: ikki marta yozilmaydi.
          </p>
        )}
        <StickyBar>
          <div className="flex gap-2">
            {!locked && <div className="w-28"><PrimaryBtn tone="muted" testId="button-back-basket" onClick={() => setReview(false)}>Ortga</PrimaryBtn></div>}
            <PrimaryBtn testId="button-submit" onClick={() => { if (locked) submit(); else { haptic(); setConfirming(true); } }} disabled={mut.isPending}>
              {mut.isPending ? 'Saqlanmoqda...' : locked ? 'Qayta yuborish' : 'Saqlash'}
            </PrimaryBtn>
          </div>
        </StickyBar>
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogContent className="max-w-[440px] rounded-2xl" data-testid="dialog-confirm">
            <AlertDialogHeader>
              <AlertDialogTitle>{moveTitle[type]}ni tasdiqlaysizmi?</AlertDialogTitle>
              <AlertDialogDescription>
                {needFrom && from?.name}{needFrom && needTo && ' \u2192 '}{needTo && to?.name} · {lines.length} qator. Saqlangach qoldiq o'zgaradi.
              </AlertDialogDescription>
            </AlertDialogHeader>
            {type === 'IN' && producedLines.length > 0 && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-[13px] leading-snug text-amber-900" data-testid="warn-produced">
                <div className="font-bold">Bu mahsulot zavod bo‘limida ishlab chiqariladi</div>
                <div className="mt-1">{producedLines.map((l) => l.product.name).join(', ')} — omborga botda <b>partiya</b> orqali kirishi kerak. Kirim qilinsa bo‘limdan xomashyo yechilmaydi va ishchilarga maosh yozilmaydi. Faqat tashqaridan kelgan bo‘lsa davom eting.</div>
              </div>
            )}
            <div className="max-h-[45vh] overflow-y-auto rounded-xl border border-border divide-y divide-border">
              {lines.map((l) => (
                <div key={l.product.id} className="flex items-center gap-3 px-3 py-2 text-[14px]">
                  <span className="min-w-0 flex-1 truncate font-semibold">{l.product.name}</span>
                  <span className="num shrink-0 font-semibold">{lineText(l)}</span>
                </div>
              ))}
            </div>
            <AlertDialogFooter className="flex-row gap-2 sm:space-x-0">
              <AlertDialogCancel className="mt-0 h-12 flex-1 rounded-xl" data-testid="button-confirm-cancel">Bekor</AlertDialogCancel>
              <AlertDialogAction className="h-12 flex-1 rounded-xl font-bold" data-testid="button-confirm-ok" disabled={!armed}
                onClick={(e) => { if (!armed) { e.preventDefault(); return; } setConfirming(false); submit(); }}>Tasdiqlash</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    );
  }

  // 2) Savat
  return (
    <div className="screen pb-16">
      <Header type={type} />
      {locLine}
      {editing && (
        <LineEditor key={editing.id} type={type} product={editing}
          initial={lines.find((l) => l.product.id === editing.id)}
          avail={type === 'IN' ? undefined : srcAvail.get(editing.id) ?? { quantity: 0, weightKg: 0 }}
          atDest={type === 'IN' ? dstAvail.get(editing.id) : undefined}
          onCancel={() => setEditing(null)}
          onSave={(line) => {
            // Yangi qator savat oxiriga; tahrirlangan qator o'z joyida qoladi.
            changeLines((ls) => ls.some((l) => l.product.id === line.product.id)
              ? ls.map((l) => (l.product.id === line.product.id ? line : l)) : [...ls, line]);
            setEditing(null); setTerm(''); haptic();
          }} />
      )}
      {lines.length > 0 && (
        <>
          <SectionLabel right={lines.length + ' qator'}>Savat</SectionLabel>
          <Panel>
            {lines.map((l) => (
              <div key={l.product.id} className={cn('flex items-center gap-2 px-3.5 py-2', editing?.id === l.product.id && 'bg-primary/5')} data-testid={'basket-line-' + l.product.id}>
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { setEditing(l.product); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>
                  <span className="block truncate text-[14.5px] font-semibold">{l.product.name}</span>
                  <span className="num text-[12.5px] text-muted-foreground">{lineText(l)}</span>
                </button>
                <button type="button" aria-label="Tahrirlash" onClick={() => { setEditing(l.product); window.scrollTo({ top: 0, behavior: 'smooth' }); }} className="grid h-9 w-9 place-items-center rounded-lg text-muted-foreground active:bg-muted"><Pencil className="h-4 w-4" /></button>
                <button type="button" aria-label="O'chirish" data-testid={'button-remove-' + l.product.id}
                  onClick={() => { if (editing?.id === l.product.id) setEditing(null); changeLines((ls) => ls.filter((x) => x.product.id !== l.product.id)); }}
                  className="grid h-9 w-9 place-items-center rounded-lg text-destructive active:bg-destructive/10"><Trash2 className="h-4 w-4" /></button>
              </div>
            ))}
          </Panel>
        </>
      )}
      {!editing && (
        <>
          <SectionLabel>{lines.length > 0 ? (type === 'IN' ? 'Yana mahsulot qo\u2018shish' : 'Yana qo\u2018shish \u2014 ' + from?.name + ' dagi qoldiq')
            : type === 'IN' ? 'Mahsulot qo\u2018shish' : from?.name + ' dagi qoldiq'}</SectionLabel>
          <SearchBox value={term} onChange={setTerm} placeholder="Nom yoki SKU" testId="input-search-product" />
          <div className="mt-2">
            {type === 'IN' && catalog.isPending ? <ListSkeleton rows={5} />
              : type === 'IN' && catalog.isError ? <InlineError onRetry={() => catalog.refetch()} retrying={catalog.isFetching} />
              : shown.length === 0 ? <Empty title={candidates.length ? 'Topilmadi' : 'Bu joy bo\u2018sh'} />
              : (
                <Panel>
                  {shown.map((p, i) => {
                    const a = type === 'IN' ? dstAvail.get(p.id) : srcAvail.get(p.id);
                    const inBasket = lines.some((l) => l.product.id === p.id);
                    return (
                      <button key={p.id} type="button" data-testid={'pick-product-' + p.id} style={{ animationDelay: Math.min(i, 14) * 18 + 'ms' }}
                        onClick={() => {
                          haptic();
                          // Xom ashyo / yarim tayyor chiqimi: avval maqsad (ishlab chiqarish / sotuv / transfer).
                          if (type === 'OUT' && isProductionKind(p.productType)) navigate(`/amal/chiqim/maqsad?wh=${fromId}&p=${p.id}`);
                          else { setEditing(p); window.scrollTo({ top: 0, behavior: 'smooth' }); }
                        }}
                        className="rise flex w-full items-center gap-3 px-3.5 py-2.5 text-left active:bg-muted/70">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14.5px] font-semibold">{p.name}</span>
                          <span className="mt-0.5 flex items-center gap-1.5"><span className="num text-[12px] text-muted-foreground">{p.sku}</span><TypeTag t={p.productType} />
                            {type === 'IN' && p.produced && <span className="rounded bg-amber-100 px-1.5 text-[10.5px] font-bold text-amber-800">partiya</span>}
                            {inBasket && <span className="rounded bg-primary px-1.5 text-[10.5px] font-bold text-primary-foreground">savatda</span>}</span>
                        </span>
                        <span className="num shrink-0 text-right text-[12.5px] text-muted-foreground">
                          {a ? qtyText(p.unitType, a.quantity, a.weightKg) : type === 'IN' ? 'yangi' : ''}
                        </span>
                      </button>
                    );
                  })}
                </Panel>
              )}
          </div>
          <StickyBar>
            <PrimaryBtn testId="button-review" onClick={() => { haptic(); setReview(true); }} disabled={lines.length === 0}>
              Davom etish{lines.length ? ` \u00b7 ${lines.length} qator` : ''}
            </PrimaryBtn>
          </StickyBar>
        </>
      )}
    </div>
  );
}

function lineText(l: Line) {
  if (l.product.unitType === 'kg') return `${fmtNum(Number(l.quantity), 0)} qop \u00b7 ${fmtNum(Number(l.weightKg), 4)} kg`;
  return `${fmtNum(Number(l.quantity))} dona`;
}

/** Joy tanlash: mahsulot bor joylar tepada, bo'sh joylar yig'ib qo'yilgan, ko'p bo'lsa qidiruv. */
function LocationPicker({ title, locs, onPick }: { title: string; locs: OmborAppLocation[]; onPick: (id: number) => void }) {
  const [q, setQ] = useState('');
  const [showEmpty, setShowEmpty] = useState(false);
  const t = norm(q);
  const list = t ? locs.filter((l) => norm(l.name).includes(t)) : locs;
  const sorted = [...list].sort((a, b) => b.productCount - a.productCount || a.name.localeCompare(b.name, 'uz', { numeric: true }));
  const busy = sorted.filter((l) => l.productCount > 0);
  const empty = sorted.filter((l) => l.productCount <= 0);
  const openEmpty = showEmpty || !!t || busy.length === 0;
  const row = (l: OmborAppLocation, i: number) => (
    <button key={l.id} type="button" data-testid={'pick-location-' + l.id} style={{ animationDelay: Math.min(i, 14) * 22 + 'ms' }}
      onClick={() => onPick(l.id)}
      className="rise flex w-full items-center gap-3 px-3.5 py-3 text-left active:bg-muted/70">
      <Container className="h-4 w-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{l.name}</span>
      {l.productCount > 0 && <span className="num text-[12px] text-muted-foreground">{l.productCount} xil</span>}
    </button>
  );
  return (
    <>
      <SectionLabel>{title}</SectionLabel>
      {locs.length > 8 && <div className="mb-2"><SearchBox value={q} onChange={setQ} placeholder="Joy nomi" testId="input-location-search" /></div>}
      {sorted.length === 0 ? <Empty title="Mos joy yo'q" /> : (
        <>
          {busy.length > 0 && <Panel>{busy.map(row)}</Panel>}
          {empty.length > 0 && (openEmpty ? (
            <Panel className={busy.length > 0 ? 'mt-2' : undefined}>{empty.map(row)}</Panel>
          ) : (
            <button type="button" onClick={() => setShowEmpty(true)} data-testid="button-show-empty"
              className="mt-2 h-11 w-full rounded-xl border border-dashed border-border text-[13.5px] font-semibold text-muted-foreground active:bg-muted/70">
              Bo'sh joylar ({empty.length})
            </button>
          ))}
        </>
      )}
    </>
  );
}

function Header({ type }: { type: MoveType }) {
  return <h1 className="px-1 pb-2 text-[22px] font-extrabold tracking-tight" data-testid="text-move-title">{moveTitle[type]}</h1>;
}

function Picked({ label, loc, onChange }: { label: string; loc: OmborAppLocation; onChange: () => void }) {
  return (
    <div className="flex items-center gap-2 rounded-xl border border-card-border bg-card px-3.5 py-2.5 text-[14px]">
      <span className="text-muted-foreground">{label}:</span>
      <span className="min-w-0 flex-1 truncate font-semibold">{loc.name}</span>
      <button type="button" className="text-[13px] font-semibold text-primary" onClick={onChange}>O'zgartirish</button>
    </div>
  );
}

function LineEditor({ type, product, initial, avail, atDest, onSave, onCancel }: {
  type: MoveType; product: Prod; initial?: Line; avail?: Avail; atDest?: Avail;
  onSave: (l: Line) => void; onCancel: () => void;
}) {
  const isKg = product.unitType === 'kg';
  const [qty, setQty] = useState(initial?.quantity ?? '');
  const [kg, setKg] = useState(initial?.weightKg ?? '');
  const q = cleanDecimal(qty, isKg ? 0 : 3);
  const w = cleanDecimal(kg, 4);
  let qErr: string | null = null;
  let wErr: string | null = null;
  if (q === null) qErr = isKg ? 'Qop soni butun son bo\u2018lsin' : 'Ko\u2018pi bilan 3 kasr xona';
  if (isKg && w === null) wErr = 'Ko\u2018pi bilan 4 kasr xona (0.1 g)';
  const qn = Number(q || 0);
  const wn = Number(w || 0);
  if (avail) {
    if (!qErr && qn > avail.quantity + EPS) qErr = `Qoldiqdan ko\u2018p (bor: ${fmtNum(avail.quantity)})`;
    if (isKg && !wErr && wn > avail.weightKg + EPS) wErr = `Qoldiqdan ko\u2018p (bor: ${fmtNum(avail.weightKg, 4)} kg)`;
  }
  const ready = !qErr && !wErr && (isKg ? wn > 0 : qn > 0);
  return (
    <div className="rise rounded-xl border border-card-border bg-card p-3.5" data-testid="panel-line-editor">
      <div className="mb-3">
        <div className="text-[16px] font-bold leading-tight">{product.name}</div>
        {type === 'IN' && product.produced && (
          <div className="mt-2 rounded-lg bg-amber-50 px-2.5 py-2 text-[12.5px] leading-snug text-amber-900" data-testid="warn-produced-line">
            Zavodda ishlab chiqariladi — odatda botda <b>partiya</b> orqali kiritiladi (xomashyo bo‘limdan yechiladi, maosh yoziladi). Bu kirim faqat tashqaridan kelgan tovar uchun.
          </div>
        )}
        <div className="mt-0.5 text-[12.5px] text-muted-foreground" data-testid="text-available">
          {avail ? <>Mavjud: <span className="num font-semibold text-foreground">{qtyText(product.unitType, avail.quantity, avail.weightKg)}</span></>
            : atDest ? <>Joyda hozir: <span className="num">{qtyText(product.unitType, atDest.quantity, atDest.weightKg)}</span></>
            : 'Joyda hozircha yo\u2018q'}
        </div>
      </div>
      <div className={cn('grid gap-2.5', isKg && 'grid-cols-2')}>
        <NumField label={isKg ? 'Qop' : 'Dona'} unit={isKg ? 'qop' : 'dona'} value={qty} onChange={setQty} decimal={!isKg}
          testId="input-qty" invalid={!!qErr} hint={qErr} />
        {isKg && <NumField label="Og'irlik" unit="kg" value={kg} onChange={setKg} step={1} testId="input-kg" invalid={!!wErr}
          hint={wErr ?? (type !== 'IN' && avail && avail.quantity > 0 && qn > 0 && !w ? 'kg majburiy' : undefined)} />}
      </div>
      <div className="mt-3.5 flex gap-2">
        <div className="w-28"><PrimaryBtn tone="muted" testId="button-cancel-line" onClick={onCancel}>Bekor</PrimaryBtn></div>
        <PrimaryBtn testId="button-add-line" disabled={!ready}
          onClick={() => onSave({ product, quantity: q || '0', weightKg: isKg ? w || null : null })}>
          {initial ? 'Yangilash' : 'Savatga qo\u2018shish'}
        </PrimaryBtn>
      </div>
    </div>
  );
}
