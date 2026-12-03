import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Tag, Plus, Pencil, EyeOff, Eye } from "lucide-react";
import { authFetch } from "@/App";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";

type LabelBrand = {
  id: number;
  name: string;
  phones: string;
  language: "uz" | "ky";
  sortOrder: number;
  active: boolean;
};

type Draft = { id?: number; name: string; phones: string; language: "uz" | "ky"; sortOrder: number };

const LANG_LABEL: Record<LabelBrand["language"], string> = { uz: "O‘zbekcha", ky: "Qirg‘izcha" };
const QUERY_KEY = ["label-brands"];

async function call(url: string, method: string, body: unknown): Promise<LabelBrand> {
  const res = await authFetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error ?? "Saqlab bo‘lmadi");
  return data as LabelBrand;
}

/** Bot partiya oxirida taklif qiladigan etiketka brendlari. «Oddiy» doim birinchi va brendsiz. */
export function LabelBrandsSection() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);

  const { data: brands = [], isLoading } = useQuery<LabelBrand[]>({
    queryKey: QUERY_KEY,
    queryFn: async () => {
      const res = await authFetch("/api/label-brands");
      if (!res.ok) throw new Error("Brendlarni yuklab bo‘lmadi");
      return res.json();
    },
  });

  const save = useMutation({
    mutationFn: (d: Draft) => {
      const body = { name: d.name.trim(), phones: d.phones, language: d.language, sortOrder: d.sortOrder };
      return d.id ? call(`/api/label-brands/${d.id}`, "PATCH", body) : call("/api/label-brands", "POST", body);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      setDraft(null);
      toast({ title: "Saqlandi", description: "Botdagi etiketka tanlovi yangilandi." });
    },
    onError: (e) => toast({ title: "Xato", description: (e as Error).message, variant: "destructive" }),
  });

  const toggle = useMutation({
    mutationFn: (b: LabelBrand) => call(`/api/label-brands/${b.id}`, "PATCH", { active: !b.active }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: QUERY_KEY }),
    onError: (e) => toast({ title: "Xato", description: (e as Error).message, variant: "destructive" }),
  });

  const nextOrder = brands.reduce((m, b) => Math.max(m, b.sortOrder), 0) + 10;

  return (
    <Card className="border-border" data-testid="label-brands-section">
      <CardContent className="p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold tracking-tight flex items-center gap-2">
              <Tag className="w-4 h-4" /> Etiketka brendlari
            </h2>
            <p className="text-sm text-muted-foreground mt-1">
              Partiya oxirida bot «Oddiy (brendsiz)» va shu ro‘yxatdagi faol brendlarni taklif qiladi.
              Tanlangan brend partiyaga yoziladi, qayta chop etishda ham o‘sha chiqadi.
            </p>
          </div>
          <Button
            onClick={() => setDraft({ name: "", phones: "", language: "uz", sortOrder: nextOrder })}
            data-testid="btn-add-label-brand"
          >
            <Plus className="w-4 h-4 mr-2" /> Brend qo‘shish
          </Button>
        </div>

        <div className="divide-y divide-border rounded-md border border-border">
          <div className="p-3 flex items-center justify-between text-sm">
            <span className="font-medium">Oddiy (brendsiz)</span>
            <span className="text-muted-foreground">doim birinchi · nomer va brend yo‘q</span>
          </div>
          {isLoading && <div className="p-3 text-sm text-muted-foreground">Yuklanmoqda…</div>}
          {brands.map((b) => (
            <div
              key={b.id}
              className={`p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${b.active ? "" : "opacity-50"}`}
              data-testid={`label-brand-${b.id}`}
            >
              <div className="min-w-0">
                <div className="font-medium flex items-center gap-2">
                  {b.name}
                  <Badge variant="outline" className="cursor-default">{LANG_LABEL[b.language]}</Badge>
                  {!b.active && <Badge variant="outline" className="cursor-default">o‘chirilgan</Badge>}
                </div>
                <div className="text-sm text-muted-foreground whitespace-pre-line">{b.phones || "telefon yo‘q"}</div>
              </div>
              <div className="flex gap-2 shrink-0">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setDraft({ id: b.id, name: b.name, phones: b.phones, language: b.language, sortOrder: b.sortOrder })}
                  data-testid={`btn-edit-label-brand-${b.id}`}
                >
                  <Pencil className="w-3.5 h-3.5 mr-1" /> Tahrirlash
                </Button>
                <Button size="sm" variant="ghost" disabled={toggle.isPending} onClick={() => toggle.mutate(b)}>
                  {b.active ? <><EyeOff className="w-3.5 h-3.5 mr-1" /> O‘chirish</> : <><Eye className="w-3.5 h-3.5 mr-1" /> Yoqish</>}
                </Button>
              </div>
            </div>
          ))}
        </div>
      </CardContent>

      <Dialog open={draft !== null} onOpenChange={(o) => !o && setDraft(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{draft?.id ? "Brendni tahrirlash" : "Yangi brend"}</DialogTitle>
          </DialogHeader>
          {draft && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label>Brend nomi (etiketka tepasida)</Label>
                <Input
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="Masalan: Diyor Mahsulotlari"
                  data-testid="input-label-brand-name"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Telefonlar (har biri yangi qatorda, ko‘pi bilan 2 ta)</Label>
                <Textarea
                  rows={2}
                  value={draft.phones}
                  onChange={(e) => setDraft({ ...draft, phones: e.target.value })}
                  placeholder="+998 90 000 00 00"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>Etiketka tili</Label>
                  <Select value={draft.language} onValueChange={(v) => setDraft({ ...draft, language: v as Draft["language"] })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="uz">O‘zbekcha</SelectItem>
                      <SelectItem value="ky">Qirg‘izcha</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label>Tartib (kichigi tepada)</Label>
                  <Input
                    type="number"
                    value={draft.sortOrder}
                    onChange={(e) => setDraft({ ...draft, sortOrder: Number(e.target.value) || 0 })}
                  />
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDraft(null)}>Bekor qilish</Button>
            <Button
              disabled={!draft || draft.name.trim().length < 2 || save.isPending}
              onClick={() => draft && save.mutate(draft)}
              data-testid="btn-save-label-brand"
            >
              {save.isPending ? "Saqlanmoqda…" : "Saqlash"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
