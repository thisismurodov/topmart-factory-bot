import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetCatalogProductProfile,
  useGetCatalogComponents,
  useUpdateCatalogProductProfile,
  useReplaceCatalogProductRecipe,
  getGetCatalogProductProfileQueryKey,
  type CatalogProductProfile,
  type CatalogProfileUpdate,
  type CatalogProductKind,
} from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Trash2, Plus } from "lucide-react";

// Yagona katalog (#282): mahsulot turi, 3 ruxsat, profil va ID bo'yicha retsept.
// Faqat katalog migratsiyasi tugagandan keyin ko'rsatiladi (ota komponent tekshiradi).

const KIND_LABEL: Record<CatalogProductKind, string> = {
  RAW_MATERIAL: "Xomashyo",
  SEMI_FINISHED: "Yarim tayyor",
  FINISHED_GOOD: "Tayyor mahsulot",
};

type Draft = {
  productKind: CatalogProductKind | "";
  canBeSold: boolean;
  canBeUsedInProduction: boolean;
  canBeUsedAsSemiFinished: boolean;
  standardText: string;
  technicalRequirements: string;
  unitWeightKg: string;
  normOutputPerInput: string;
  wastePct: string;
};

type RecipeDraft = { componentProductId: number; qtyPerUnit: string; unit: "kg" | "dona" | "metr" };

const toStr = (v: number | null) => (v === null ? "" : String(v));
const toNum = (s: string): number | null => (s.trim() === "" ? null : Number(s.replace(",", ".")));

function draftFrom(p: CatalogProductProfile): Draft {
  return {
    productKind: p.productKind ?? "",
    canBeSold: p.canBeSold,
    canBeUsedInProduction: p.canBeUsedInProduction,
    canBeUsedAsSemiFinished: p.canBeUsedAsSemiFinished,
    standardText: p.standardText ?? "",
    technicalRequirements: p.technicalRequirements ?? "",
    unitWeightKg: toStr(p.unitWeightKg),
    normOutputPerInput: toStr(p.normOutputPerInput),
    wastePct: toStr(p.wastePct),
  };
}

function recipeFrom(p: CatalogProductProfile): RecipeDraft[] {
  return p.recipe.map((r) => ({ componentProductId: r.componentProductId, qtyPerUnit: String(r.qtyPerUnit), unit: r.unit }));
}

function errorText(e: unknown): string {
  const data = (e as { data?: { error?: string } })?.data;
  return data?.error ?? (e instanceof Error ? e.message : "Saqlanmadi");
}

type ComponentCost = { costPrice: number; currencyType: string };

// Mahsulot turi tanlanganda ruxsatlar shu holatga o'rnatiladi (keyin qo'lda o'zgartirish mumkin).
const KIND_PRESET: Record<CatalogProductKind, Pick<Draft, "canBeUsedInProduction" | "canBeUsedAsSemiFinished">> = {
  RAW_MATERIAL: { canBeUsedInProduction: true, canBeUsedAsSemiFinished: false },
  SEMI_FINISHED: { canBeUsedInProduction: true, canBeUsedAsSemiFinished: true },
  FINISHED_GOOD: { canBeUsedInProduction: false, canBeUsedAsSemiFinished: false },
};

const fmtMoney = (v: number) => new Intl.NumberFormat("uz-UZ", { maximumFractionDigits: 0 }).format(Math.round(v));

export function CatalogProfileTab({ productId, productUnitType, productWeight, usdRate, costById, onProfileSaved }: {
  productId: number;
  productUnitType?: string;
  productWeight?: number;
  usdRate?: number;
  costById?: Map<number, ComponentCost>;
  onProfileSaved?: (p: CatalogProductProfile) => void;
}) {
  const qc = useQueryClient();
  const profileQ = useGetCatalogProductProfile(productId);
  const compsQ = useGetCatalogComponents();
  const saveProfile = useUpdateCatalogProductProfile();
  const saveRecipe = useReplaceCatalogProductRecipe();

  const [draft, setDraft] = useState<Draft | null>(null);
  const [recipe, setRecipe] = useState<RecipeDraft[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Qoralamalar faqat BIR MARTA (mahsulot ochilganda) serverdan to'ldiriladi. Keyingi
  // saqlash/yangilanishlar faqat saqlangan bo'limni yangilaydi — ikkinchi bo'limdagi
  // saqlanmagan o'zgarishlar yo'qolmaydi.
  const loadedFor = useRef<number | null>(null);
  useEffect(() => {
    if (!profileQ.data || loadedFor.current === productId) return;
    loadedFor.current = productId;
    setDraft(draftFrom(profileQ.data));
    setRecipe(recipeFrom(profileQ.data));
  }, [profileQ.data, productId]);

  if (profileQ.isLoading || !draft) return <Skeleton className="h-40 w-full" />;
  if (profileQ.isError) return <p className="text-sm text-destructive">Profil yuklanmadi.</p>;

  const comps = (compsQ.data ?? []).filter((c) => c.id !== productId);
  const compById = new Map(comps.map((c) => [c.id, c]));
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft({ ...draft, [k]: v });

  const onDone = (p: CatalogProductProfile, text: string) => {
    qc.setQueryData(getGetCatalogProductProfileQueryKey(productId), p);
    setMsg({ ok: true, text });
  };

  function handleSaveProfile() {
    const body: CatalogProfileUpdate = {
      productKind: draft!.productKind === "" ? null : draft!.productKind,
      // Savdo belgisi "Asosiy ma'lumot"dagi «Sotiladi» orqali boshqariladi (in_sales ↔ can_be_sold).
      canBeUsedInProduction: draft!.canBeUsedInProduction,
      canBeUsedAsSemiFinished: draft!.canBeUsedAsSemiFinished,
      standardText: draft!.standardText.trim() || null,
      technicalRequirements: draft!.technicalRequirements.trim() || null,
      unitWeightKg: toNum(draft!.unitWeightKg),
      normOutputPerInput: toNum(draft!.normOutputPerInput),
      wastePct: toNum(draft!.wastePct),
    };
    for (const v of [body.unitWeightKg, body.normOutputPerInput, body.wastePct]) {
      if (v !== null && v !== undefined && !Number.isFinite(v)) { setMsg({ ok: false, text: "Son noto‘g‘ri kiritilgan" }); return; }
    }
    setMsg(null);
    saveProfile.mutate({ id: productId, data: body }, {
      onSuccess: (p) => { setDraft(draftFrom(p)); onDone(p, "Profil saqlandi"); onProfileSaved?.(p); },
      onError: (e) => setMsg({ ok: false, text: errorText(e) }),
    });
  }

  function handleSaveRecipe() {
    const lines = recipe.map((r) => ({ componentProductId: r.componentProductId, qtyPerUnit: Number(r.qtyPerUnit.replace(",", ".")), unit: r.unit }));
    if (lines.some((l) => !(l.qtyPerUnit > 0))) { setMsg({ ok: false, text: "Miqdor 0 dan katta bo‘lishi kerak" }); return; }
    setMsg(null);
    saveRecipe.mutate({ id: productId, data: { lines } }, {
      onSuccess: (p) => { setRecipe(recipeFrom(p)); onDone(p, "Retsept saqlandi"); onProfileSaved?.(p); },
      onError: (e) => setMsg({ ok: false, text: errorText(e) }),
    });
  }

  function addLine(idStr: string) {
    const c = compById.get(Number(idStr));
    if (!c || recipe.some((r) => r.componentProductId === c.id)) return;
    const unit = (["kg", "dona", "metr"].includes(c.unitType.toLowerCase()) ? c.unitType.toLowerCase() : "kg") as RecipeDraft["unit"];
    setRecipe([...recipe, { componentProductId: c.id, qtyPerUnit: "", unit }]);
  }

  const nameOf = (id: number) =>
    compById.get(id)?.name ?? profileQ.data?.recipe.find((r) => r.componentProductId === id)?.componentName ?? `#${id}`;

  const lineCost = (r: RecipeDraft): number | null => {
    const cc = costById?.get(r.componentProductId);
    if (!cc || !(cc.costPrice > 0)) return null;
    const q = Number(r.qtyPerUnit.replace(",", "."));
    if (!Number.isFinite(q)) return 0;
    return q * cc.costPrice * (cc.currencyType === "USD" ? (usdRate ?? 0) : 1);
  };
  const recipeTotal = recipe.reduce((s, r) => s + (lineCost(r) ?? 0), 0);
  const missing = recipe.filter((r) => lineCost(r) === null).map((r) => nameOf(r.componentProductId));


  return (
    <div className="space-y-5 pt-2">
      <section className="space-y-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">Tur va ruxsatlar</p>
        <div>
          <label className="text-sm font-medium">Mahsulot turi</label>
          <Select value={draft.productKind || "none"} onValueChange={(v) => {
            if (v === "none") { set("productKind", ""); return; }
            const k = v as CatalogProductKind;
            setDraft({ ...draft, productKind: k, ...KIND_PRESET[k] });
          }}>
            <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Belgilanmagan</SelectItem>
              {(Object.keys(KIND_LABEL) as CatalogProductKind[]).map((k) => (
                <SelectItem key={k} value={k}>{KIND_LABEL[k]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <p className="text-xs text-muted-foreground">
          Tur tanlansa quyidagi belgilar o‘zi qo‘yiladi. Sotilishi «Asosiy ma'lumot»dagi «Sotiladi» bilan belgilanadi.
        </p>
        {([
          ["canBeUsedInProduction", "Boshqa mahsulot retseptida sarflanadi (xomashyo)"],
          ["canBeUsedAsSemiFinished", "Yarim tayyor mahsulot sifatida sarflanadi"],
        ] as const).map(([k, label]) => (
          <label key={k} className="flex items-center justify-between gap-3 text-sm">
            <span>{label}</span>
            <Switch checked={draft[k]} onCheckedChange={(v) => set(k, v)} />
          </label>
        ))}
      </section>

      <section className="space-y-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">Profil</p>
        <div>
          <label className="text-sm font-medium">Standart (GOST/TU)</label>
          <Input className="mt-1" value={draft.standardText} onChange={(e) => set("standardText", e.target.value)} />
        </div>
        <div>
          <label className="text-sm font-medium">Texnik talablar</label>
          <textarea
            className="mt-1 w-full min-h-[72px] rounded-md border bg-background px-3 py-2 text-sm"
            value={draft.technicalRequirements}
            onChange={(e) => set("technicalRequirements", e.target.value)}
          />
        </div>
        <div className="grid grid-cols-3 gap-2">
          <div>
            <label className="text-xs font-medium">1 dona vazni, kg</label>
            <Input inputMode="decimal" className="mt-1" value={draft.unitWeightKg} onChange={(e) => set("unitWeightKg", e.target.value)} />
          </div>
          <div>
            <label className="text-xs font-medium">Norma chiqish</label>
            <Input inputMode="decimal" className="mt-1" value={draft.normOutputPerInput} onChange={(e) => set("normOutputPerInput", e.target.value)} />
          </div>
          <div>
            <label className="text-xs font-medium">Chiqindi, %</label>
            <Input inputMode="decimal" className="mt-1" value={draft.wastePct} onChange={(e) => set("wastePct", e.target.value)} />
          </div>
        </div>
        <Button type="button" onClick={handleSaveProfile} disabled={saveProfile.isPending}>
          {saveProfile.isPending ? "Saqlanmoqda..." : "Profilni saqlash"}
        </Button>
      </section>

      <section className="space-y-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground border-b pb-1">
          Retsept — 1 {productUnitType === "kg" ? (productWeight && productWeight !== 1 ? `birlik (${productWeight} kg)` : "kg") : "dona"} uchun
        </p>
        {recipe.length === 0 && <p className="text-sm text-muted-foreground">Retsept yo‘q.</p>}
        {recipe.map((r, i) => (
          <div key={r.componentProductId} className="flex items-center gap-2">
            <span className="flex-1 text-sm truncate" title={nameOf(r.componentProductId)}>{nameOf(r.componentProductId)}</span>
            <Input
              inputMode="decimal" className="w-24" value={r.qtyPerUnit}
              onChange={(e) => setRecipe(recipe.map((x, j) => (j === i ? { ...x, qtyPerUnit: e.target.value } : x)))}
            />
            <span className="w-10 text-xs text-muted-foreground">{r.unit}</span>
            <span className={`w-24 text-right text-xs font-mono ${lineCost(r) === null ? "text-amber-600" : "text-muted-foreground"}`}>
              {lineCost(r) === null ? "narx yo‘q" : fmtMoney(lineCost(r)!)}
            </span>
            <Button type="button" size="icon" variant="ghost" aria-label="O‘chirish"
              onClick={() => setRecipe(recipe.filter((_, j) => j !== i))}>
              <Trash2 className="w-4 h-4" />
            </Button>
          </div>
        ))}
        <div className="flex items-center gap-2">
          <Plus className="w-4 h-4 text-muted-foreground" />
          <Select value="" onValueChange={addLine}>
            <SelectTrigger className="flex-1"><SelectValue placeholder="Komponent qo‘shish (faqat ruxsat etilganlar)" /></SelectTrigger>
            <SelectContent>
              {comps.filter((c) => !recipe.some((r) => r.componentProductId === c.id)).map((c) => (
                <SelectItem key={c.id} value={String(c.id)}>{c.name} ({c.unitType})</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {recipe.length > 0 && (
          <div className="flex justify-between rounded-md bg-muted/40 px-2 py-1.5 text-sm">
            <span>Xomashyo tannarxi</span>
            <span className="font-mono font-medium">{fmtMoney(recipeTotal)} so‘m</span>
          </div>
        )}
        {missing.length > 0 && (
          <p className="text-xs text-amber-600">
            Tan narxi kiritilmagan: {missing.join(", ")}. Shu komponent mahsulotini ochib «Tan narx» ni to‘ldiring — aks holda u 0 deb hisoblanadi.
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Narx = miqdor × komponentning «Tan narx»i (USD bo‘lsa joriy kurs bilan so‘mga). Birlik komponentning ombor birligidan olinadi.
          Tannarx saqlangan retseptdan hisoblanadi — o‘zgartirsangiz «Retseptni saqlash» ni bosing.
        </p>
        <Button type="button" onClick={handleSaveRecipe} disabled={saveRecipe.isPending}>
          {saveRecipe.isPending ? "Saqlanmoqda..." : "Retseptni saqlash"}
        </Button>
      </section>

      {msg && <p className={`text-sm ${msg.ok ? "text-green-600" : "text-destructive"}`}>{msg.text}</p>}
    </div>
  );
}
