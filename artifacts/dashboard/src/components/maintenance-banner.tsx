import { useGetSystemMode, getGetSystemModeQueryKey } from "@workspace/api-client-react";
import { Wrench } from "lucide-react";

/**
 * Cutover paytida (public.system_mode = 'maintenance') sahifa tepasida
 * ko'rinadigan ogohlantirish. API bu vaqtda barcha yozuvchi so'rovlarni 503
 * bilan rad etadi; banner foydalanuvchiga sababini oldindan aytadi.
 */
export function MaintenanceBanner() {
  const { data } = useGetSystemMode({
    query: {
      queryKey: getGetSystemModeQueryKey(),
      refetchInterval: 15000,
      refetchOnWindowFocus: true,
    },
  });
  if (data?.mode !== "maintenance") return null;
  return (
    <div
      role="alert"
      className="flex items-start gap-3 border-b border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 md:px-8"
    >
      <Wrench className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div>
        <div className="font-semibold">Tizim yangilanmoqda</div>
        <div>{data.message ?? "Hozircha ma'lumot kiritib bo'lmaydi. Ko'rish mumkin, saqlash vaqtincha yopiq."}</div>
      </div>
    </div>
  );
}
