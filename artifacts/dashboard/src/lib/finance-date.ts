/** Legacy distribution dates are local wall-clock text, not UTC instants. */
export function formatFinanceDate(value: string): string {
  const local = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/.exec(value);
  if (local) return `${local[3]}.${local[2]}.${local[1]}${local[4] ? `, ${local[4]}:${local[5]}` : ""}`;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Asia/Tashkent", dateStyle: "short", timeStyle: "short",
  }).format(date);
}
