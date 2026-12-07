import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { authFetch } from "@/App";

// Mahsulot rasmlari: fayl App Storage'ga to'g'ridan-to'g'ri (presigned PUT) yuklanadi,
// API'da faqat ob'ekt yo'li saqlanadi (`product_images`).

export type ProductImage = { productId: number; imageUrl: string | null; updatedAt: string };

export const PRODUCT_IMAGES_KEY = ["product-images"] as const;
const MAX_BYTES = 10 * 1024 * 1024;

export function useProductImages() {
  return useQuery<ProductImage[]>({
    queryKey: PRODUCT_IMAGES_KEY,
    queryFn: async () => {
      const r = await authFetch("/api/product-images");
      if (!r.ok) throw new Error("Rasmlar yuklanmadi");
      return r.json();
    },
    staleTime: 60_000,
  });
}

async function readError(r: Response, fallback: string): Promise<never> {
  const body = await r.json().catch(() => null) as { error?: string } | null;
  throw new Error(body?.error ?? fallback);
}

export async function uploadProductImage(productId: number, file: File): Promise<ProductImage> {
  if (!file.type.startsWith("image/")) throw new Error("Faqat rasm fayli tanlang");
  if (file.size > MAX_BYTES) throw new Error("Rasm 10 MB dan oshmasin");

  const req = await authFetch("/api/storage/uploads/request-url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: file.name, size: file.size, contentType: file.type }),
  });
  if (!req.ok) await readError(req, "Yuklash manzili olinmadi");
  const { uploadURL, objectPath } = await req.json() as { uploadURL: string; objectPath: string };

  const put = await fetch(uploadURL, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
  if (!put.ok) throw new Error("Rasm omborga yuklanmadi");

  const save = await authFetch(`/api/product-images/${productId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ objectPath }),
  });
  if (!save.ok) await readError(save, "Rasm mahsulotga bog‘lanmadi");
  return save.json();
}

export function useSetProductImage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ productId, file }: { productId: number; file: File }) => uploadProductImage(productId, file),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: PRODUCT_IMAGES_KEY });
      qc.invalidateQueries({ queryKey: ["yard-container"] });
    },
  });
}

export function useRemoveProductImage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (productId: number) => {
      const r = await authFetch(`/api/product-images/${productId}`, { method: "DELETE" });
      if (!r.ok) await readError(r, "Rasm o‘chirilmadi");
      return r.json();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: PRODUCT_IMAGES_KEY });
      qc.invalidateQueries({ queryKey: ["yard-container"] });
    },
  });
}
