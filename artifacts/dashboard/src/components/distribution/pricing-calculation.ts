/** The last edited field stays authoritative when acquisition cost changes. */
export function pricingFields(
  source: "markup" | "retail", supply: number, rate: number | null,
  markup: string, retail: string,
) {
  const basis = rate === null ? null : supply * rate;
  const usable = basis !== null && Number.isFinite(basis) && basis > 0;
  const value = (text: string) => Number(text.trim().replace(",", "."));
  const markupValue = source === "markup" ? markup
    : usable && retail.trim() && Number.isFinite(value(retail))
      ? String(Math.round((value(retail) / basis - 1) * 100 * 10000) / 10000) : "";
  const retailValue = source === "retail" ? retail
    : usable && markup.trim() && Number.isFinite(value(markup))
      ? String(Math.round(basis * (1 + value(markup) / 100))) : "";
  return { basis, markupValue, retailValue };
}
