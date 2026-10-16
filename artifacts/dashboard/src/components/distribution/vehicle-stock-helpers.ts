/**
 * Pure helpers for the vehicle stock UI. Kept free of React so they can be unit-tested.
 */

/**
 * Exact (case-insensitive, trimmed) movement types that unambiguously mean a sale.
 * Substring matching is intentionally avoided: "TRANSFER_IN", "RETURN_OUT", "INBOUND"
 * etc. must never be treated as a sale.
 */
const SALE_MOVEMENT_TYPES = new Set(["SALE", "SOLD", "VEHICLE_SALE"]);
const LOAD_MOVEMENT_TYPES = new Set(["IN", "LOAD", "VEHICLE_LOAD", "TRANSFER_IN"]);
const UNLOAD_MOVEMENT_TYPES = new Set(["OUT", "UNLOAD", "VEHICLE_UNLOAD", "TRANSFER_OUT", "RETURN"]);

export type MovementKind = "sale" | "load" | "unload" | "other";

export function classifyMovementType(type: string | null | undefined): MovementKind {
  if (!type) return "other";
  const t = type.trim().toUpperCase();
  if (SALE_MOVEMENT_TYPES.has(t)) return "sale";
  if (LOAD_MOVEMENT_TYPES.has(t)) return "load";
  if (UNLOAD_MOVEMENT_TYPES.has(t)) return "unload";
  return "other";
}

export function isSaleMovement(type: string | null | undefined): boolean {
  return classifyMovementType(type) === "sale";
}

export function formatQty(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return n.toLocaleString("uz-UZ", { maximumFractionDigits: 4 });
}

export function formatDateTime(s: string | null | undefined): string {
  return s ? s.slice(0, 16).replace("T", " ") : "—";
}
