import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { authFetch } from "@/App";
import { useToast } from "@/hooks/use-toast";
import { SalesBotProductsSection } from "@/components/distribution/SalesBotProductsSection";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

function CreateExternalProductDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState("");
  const [unitType, setUnitType] = useState("dona");
  const [currencyType, setCurrencyType] = useState("UZS");
  const [defaultSalePrice, setDefaultSalePrice] = useState("");
  const [piecesPerBox, setPiecesPerBox] = useState("1");
  
  const { toast } = useToast();
  const qc = useQueryClient();

  const createMutation = useMutation({
    mutationFn: async () => {
      if (!name.trim()) throw new Error("Mahsulot nomi kiritilishi shart");
      const price = Number(defaultSalePrice);
      if (!Number.isFinite(price) || price < 0) throw new Error("Narx to'g'ri kiritilmadi");
      const ppb = Number(piecesPerBox);
      if (!Number.isSafeInteger(ppb) || ppb < 1) throw new Error("Qutidagi soni 1 yoki undan katta butun son bo'lishi kerak");

      const body = {
        name: name.trim(),
        unitType,
        currencyType,
        defaultSalePrice: price,
        piecesPerBox: ppb,
        inSales: true,
        inProduction: false,
        active: true,
        // Generic defaults for external products to pass API validations
        weight: 1,
        rate: 0,
        rateType: unitType,
      };

      const res = await authFetch("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error || "Qo'shishda xatolik yuz berdi");
      }
      return res.json();
    },
    onSuccess: () => {
      toast({ title: "Tashqi mahsulot qo'shildi" });
      qc.invalidateQueries({ queryKey: ["savdo-bot-products"] });
      qc.invalidateQueries({ queryKey: ["v3-products"] });
      onClose();
      // Reset form
      setName("");
      setDefaultSalePrice("");
      setPiecesPerBox("1");
      setUnitType("dona");
      setCurrencyType("UZS");
    },
    onError: (err: any) => {
      toast({ title: "Xatolik", description: err.message, variant: "destructive" });
    }
  });

  return (
    <Dialog open={open} onOpenChange={o => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Tashqi mahsulot qo'shish</DialogTitle>
          <DialogDescription>
            Faqat Top Mart sotadigan, Diyor Mahsulotlari ishlab chiqarmaydigan mahsulot yaratish.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Nomi</Label>
            <Input placeholder="Masalan: Pepsi 1L" value={name} onChange={e => setName(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>Sotuv narxi</Label>
              <Input type="number" min="0" placeholder="10000" value={defaultSalePrice} onChange={e => setDefaultSalePrice(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label>Valyuta</Label>
              <Select value={currencyType} onValueChange={setCurrencyType}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="UZS">So'm (UZS)</SelectItem>
                  <SelectItem value="USD">Dollar (USD)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>O'lchov birligi</Label>
              <Select value={unitType} onValueChange={setUnitType}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="dona">Dona</SelectItem>
                  <SelectItem value="kg">Kg</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>Qutidagi soni (dona)</Label>
              <Input type="number" min="1" step="1" value={piecesPerBox} onChange={e => setPiecesPerBox(e.target.value)} />
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={createMutation.isPending}>Bekor qilish</Button>
          <Button onClick={() => createMutation.mutate()} disabled={createMutation.isPending || !name.trim() || !defaultSalePrice}>
            {createMutation.isPending ? "Saqlanmoqda..." : "Saqlash"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function TopMartProductsTab() {
  const [createOpen, setCreateOpen] = useState(false);

  return (
    <>
      <SalesBotProductsSection onCreateMaster={() => setCreateOpen(true)} />
      {createOpen && <CreateExternalProductDialog open={createOpen} onClose={() => setCreateOpen(false)} />}
    </>
  );
}
