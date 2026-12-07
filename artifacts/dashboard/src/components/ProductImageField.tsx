import { useRef, useState } from "react";
import { ImagePlus, Loader2, Trash2, Package } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useProductImages, useSetProductImage, useRemoveProductImage } from "@/lib/product-images";

// Mahsulot profilidagi rasm maydoni: ko'rish, almashtirish, o'chirish.
export function ProductImageField({ productId }: { productId: number }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState("");
  const { data } = useProductImages();
  const setImg = useSetProductImage();
  const removeImg = useRemoveProductImage();
  const current = data?.find((i) => i.productId === productId)?.imageUrl ?? null;
  const busy = setImg.isPending || removeImg.isPending;

  function onPick(file: File | undefined) {
    if (!file) return;
    setErr("");
    setImg.mutate({ productId, file }, { onError: (e) => setErr((e as Error).message) });
  }

  return (
    <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-2.5" data-testid="product-image-field">
      <div className="h-16 w-16 shrink-0 overflow-hidden rounded-md border bg-background flex items-center justify-center">
        {current
          ? <img src={current} alt="" className="h-full w-full object-cover" />
          : <Package className="h-6 w-6 text-muted-foreground" />}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">Mahsulot rasmi</span>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={busy}
            onClick={() => inputRef.current?.click()} data-testid="button-upload-product-image">
            {setImg.isPending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="mr-1.5 h-3.5 w-3.5" />}
            {current ? "Almashtirish" : "Rasm yuklash"}
          </Button>
          {current && (
            <Button type="button" size="sm" variant="ghost" disabled={busy}
              onClick={() => { setErr(""); removeImg.mutate(productId, { onError: (e) => setErr((e as Error).message) }); }}>
              <Trash2 className="mr-1.5 h-3.5 w-3.5" /> O‘chirish
            </Button>
          )}
        </div>
        {err && <span className="text-xs text-destructive">{err}</span>}
      </div>
      <input ref={inputRef} type="file" accept="image/*" className="hidden"
        onChange={(e) => { onPick(e.target.files?.[0]); e.target.value = ""; }} />
    </div>
  );
}
