// ─────────────────────────────────────────────────────────────────────────────
// DM-001 loading-cart drafts — durable, operator-owned, stock-neutral.
//
// A half-finished Telegram loading cart used to live only in the bot's
// PicklePersistence user_data, so a restart, /start or a session clear could
// drop it. This service keeps ONE draft row per operator in
// distribution.vehicle_handoff_drafts:
//
//   • Every write is guarded by `revision` (optimistic concurrency): the client
//     must send the revision it last saw; a stale write is a 409, never a
//     silent overwrite. The row is never hard-deleted — discard/finalize keep a
//     tombstone so the revision stays monotonic and an old save cannot
//     resurrect a discarded cart.
//   • The draft NEVER touches inventory, stock_movements, handoffs or labels.
//   • Finalizing uses a server-derived operationKey
//     (`vehicle-handoff-draft:<id>:<revision>`). Handoff creation is idempotent
//     on that key, so repeated "Tayyorlash" taps — even across a bot restart —
//     replay the SAME handoff. If the bot dies between creating the handoff and
//     marking the draft finalized, any later read/write self-heals the draft to
//     `finalized` by looking up the handoff with that key.
//   • Legacy rows that stored a package count as a piece count
//     (measuredPackages on a non-kg product) are refused in `items`; they may
//     only be kept verbatim in `recoveredEntries` for manual re-entry and are
//     never converted automatically.
// ─────────────────────────────────────────────────────────────────────────────

import type { PoolClient } from "pg";
import { z } from "zod";
import {
  HandoffConflictError,
  HandoffNotFoundError,
  HandoffValidationError,
} from "./handoff-service";

/** Runtime DDL — must stay identical to the copies in
 *  artifacts/distribution-bot/database/connection.py (_VEHICLE_DDL) and
 *  scripts/src/init-distribution.ts (VEHICLE_DDL). */
export const VEHICLE_HANDOFF_DRAFTS_DDL = `
CREATE TABLE IF NOT EXISTS distribution.vehicle_handoff_drafts (
    id                     SERIAL PRIMARY KEY,
    operator_ref           TEXT NOT NULL,
    status                 TEXT NOT NULL DEFAULT 'active',
    revision               INTEGER NOT NULL DEFAULT 1,
    source_warehouse_id    INTEGER,
    source_warehouse_name  TEXT,
    items                  JSONB NOT NULL,
    recovered_entries      JSONB NOT NULL,
    finalized_handoff_id   INTEGER,
    created_at             TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    updated_at             TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    CONSTRAINT vehicle_handoff_drafts_status_check CHECK (status IN ('active','discarded','finalized')),
    CONSTRAINT vehicle_handoff_drafts_revision_check CHECK (revision >= 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_vehicle_handoff_drafts_operator
    ON distribution.vehicle_handoff_drafts (operator_ref);
`;

export const OPERATOR_REF_RE = /^tg-[1-9][0-9]{0,19}$/;
const MAX_LINES = 100;
const MAX_KG = 999999999.9999;

const draftItem = z
  .object({
    mahsulotId: z.number().int().positive(),
    name: z.string().trim().min(1).max(300),
    quantity: z.number().int().positive().max(1_000_000),
    weightKg: z.number().positive().max(MAX_KG),
    piecesPerBox: z.number().int().positive().max(1_000_000),
    unitType: z.enum(["kg", "dona"]),
    measuredPackages: z.boolean().optional(),
  })
  .strict();

// Recovered legacy rows are kept verbatim for the operator to re-enter by
// hand. Shape is deliberately lenient (they predate the strict cart contract)
// but bounded.
const recoveredEntry = z
  .object({
    mahsulotId: z.number().int().positive(),
    name: z.string().trim().min(1).max(300),
    quantity: z.number().int().nonnegative().max(1_000_000),
    weightKg: z.number().nonnegative().max(MAX_KG),
    unitType: z.string().max(20).nullable().optional(),
    measuredPackages: z.boolean().optional(),
  })
  .strict();

export const SaveDraftBody = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    sourceWarehouseId: z.number().int().positive().nullable(),
    sourceWarehouseName: z.string().trim().min(1).max(200).nullable(),
    items: z.array(draftItem).max(MAX_LINES),
    recoveredEntries: z.array(recoveredEntry).max(MAX_LINES),
  })
  .strict();

export const DiscardDraftBody = z
  .object({
    expectedRevision: z.number().int().positive(),
    confirm: z.literal(true),
  })
  .strict();

export const FinalizeDraftBody = z
  .object({
    expectedRevision: z.number().int().positive(),
    handoffId: z.number().int().positive(),
  })
  .strict();

export type SaveDraftInput = z.infer<typeof SaveDraftBody>;

export interface DraftDto {
  id: number;
  operatorRef: string;
  status: "active";
  revision: number;
  sourceWarehouseId: number | null;
  sourceWarehouseName: string | null;
  items: unknown[];
  recoveredEntries: unknown[];
  operationKey: string;
  updatedAt: string;
}

export interface DraftState {
  /** Active draft, or null when none/discarded/finalized. */
  draft: DraftDto | null;
  /** Current revision for this operator (0 when no row ever existed). */
  revision: number;
  /** Set when the latest draft became a handoff. */
  finalizedHandoffId: number | null;
}

export class DraftRevisionConflictError extends HandoffConflictError {
  constructor(public readonly state: DraftState) {
    super(
      state.finalizedHandoffId != null && state.draft == null
        ? `Draft already finalized as handoff #${state.finalizedHandoffId}`
        : "Draft revision mismatch — reload the draft",
    );
  }
}

export function draftOperationKey(id: number, revision: number): string {
  return `vehicle-handoff-draft:${id}:${revision}`;
}

type Row = {
  id: number;
  operator_ref: string;
  status: string;
  revision: number;
  source_warehouse_id: number | null;
  source_warehouse_name: string | null;
  items: unknown[];
  recovered_entries: unknown[];
  finalized_handoff_id: number | null;
  updated_at: Date;
};

function toState(row: Row | undefined): DraftState {
  if (!row) return { draft: null, revision: 0, finalizedHandoffId: null };
  const revision = Number(row.revision);
  const finalizedHandoffId =
    row.finalized_handoff_id != null ? Number(row.finalized_handoff_id) : null;
  if (row.status !== "active") {
    return { draft: null, revision, finalizedHandoffId };
  }
  return {
    draft: {
      id: Number(row.id),
      operatorRef: row.operator_ref,
      status: "active",
      revision,
      sourceWarehouseId:
        row.source_warehouse_id != null ? Number(row.source_warehouse_id) : null,
      sourceWarehouseName: row.source_warehouse_name,
      items: row.items ?? [],
      recoveredEntries: row.recovered_entries ?? [],
      operationKey: draftOperationKey(Number(row.id), revision),
      updatedAt: new Date(row.updated_at).toISOString(),
    },
    revision,
    finalizedHandoffId: null,
  };
}

export function assertOperatorRef(ref: string): void {
  if (!OPERATOR_REF_RE.test(ref)) {
    throw new HandoffValidationError("Invalid operatorRef");
  }
}

/** Lock + self-heal: if the active revision's operationKey already produced a
 *  handoff (bot crashed after create, before finalize), mark it finalized. */
async function lockAndReconcile(
  client: PoolClient,
  operatorRef: string,
): Promise<Row | undefined> {
  const r = await client.query<Row>(
    `SELECT * FROM distribution.vehicle_handoff_drafts
      WHERE operator_ref = $1 FOR UPDATE`,
    [operatorRef],
  );
  const row = r.rows[0];
  if (!row || row.status !== "active") return row;
  const h = await client.query<{ id: number }>(
    `SELECT id FROM distribution.vehicle_handoffs WHERE operation_key = $1`,
    [draftOperationKey(Number(row.id), Number(row.revision))],
  );
  if (!h.rows.length) return row;
  const u = await client.query<Row>(
    `UPDATE distribution.vehicle_handoff_drafts
        SET status = 'finalized', revision = revision + 1,
            finalized_handoff_id = $2, updated_at = NOW()
      WHERE id = $1 RETURNING *`,
    [row.id, h.rows[0].id],
  );
  return u.rows[0];
}

export async function getDraftInTx(
  client: PoolClient,
  operatorRef: string,
): Promise<DraftState> {
  assertOperatorRef(operatorRef);
  return toState(await lockAndReconcile(client, operatorRef));
}

export async function saveDraftInTx(
  client: PoolClient,
  operatorRef: string,
  input: SaveDraftInput,
): Promise<DraftState> {
  assertOperatorRef(operatorRef);
  const seen = new Set<number>();
  for (const it of input.items) {
    if (seen.has(it.mahsulotId)) {
      throw new HandoffValidationError(`Duplicate mahsulotId ${it.mahsulotId} in draft`);
    }
    seen.add(it.mahsulotId);
    if (it.measuredPackages && it.unitType !== "kg") {
      throw new HandoffValidationError(
        "Legacy package-as-piece rows must stay in recoveredEntries; they are never converted automatically",
      );
    }
  }
  if (input.items.length > 0 && input.sourceWarehouseId == null) {
    throw new HandoffValidationError("sourceWarehouseId is required when the draft has items");
  }
  const row = await lockAndReconcile(client, operatorRef);
  const current = toState(row);
  if (current.revision !== input.expectedRevision) {
    throw new DraftRevisionConflictError(current);
  }
  const params = [
    operatorRef,
    input.sourceWarehouseId,
    input.sourceWarehouseName,
    JSON.stringify(input.items),
    JSON.stringify(input.recoveredEntries),
  ];
  let out: Row;
  if (!row) {
    try {
      await client.query("SAVEPOINT draft_insert");
      const ins = await client.query<Row>(
        `INSERT INTO distribution.vehicle_handoff_drafts
           (operator_ref, status, revision, source_warehouse_id,
            source_warehouse_name, items, recovered_entries)
         VALUES ($1, 'active', 1, $2, $3, $4::jsonb, $5::jsonb)
         RETURNING *`,
        params,
      );
      await client.query("RELEASE SAVEPOINT draft_insert");
      out = ins.rows[0];
    } catch (e) {
      await client.query("ROLLBACK TO SAVEPOINT draft_insert");
      if ((e as { code?: string }).code === "23505") {
        throw new DraftRevisionConflictError(
          toState(await lockAndReconcile(client, operatorRef)),
        );
      }
      throw e;
    }
  } else {
    const upd = await client.query<Row>(
      `UPDATE distribution.vehicle_handoff_drafts
          SET status = 'active', revision = revision + 1,
              source_warehouse_id = $2, source_warehouse_name = $3,
              items = $4::jsonb, recovered_entries = $5::jsonb,
              finalized_handoff_id = NULL, updated_at = NOW()
        WHERE operator_ref = $1 RETURNING *`,
      params,
    );
    out = upd.rows[0];
  }
  return toState(out);
}

export async function discardDraftInTx(
  client: PoolClient,
  operatorRef: string,
  expectedRevision: number,
): Promise<DraftState> {
  assertOperatorRef(operatorRef);
  const row = await lockAndReconcile(client, operatorRef);
  const current = toState(row);
  if (!row || !current.draft) throw new HandoffNotFoundError("No active draft");
  if (current.revision !== expectedRevision) {
    throw new DraftRevisionConflictError(current);
  }
  const u = await client.query<Row>(
    `UPDATE distribution.vehicle_handoff_drafts
        SET status = 'discarded', revision = revision + 1,
            items = '[]'::jsonb, recovered_entries = '[]'::jsonb,
            source_warehouse_id = NULL, source_warehouse_name = NULL,
            updated_at = NOW()
      WHERE id = $1 RETURNING *`,
    [row.id],
  );
  return toState(u.rows[0]);
}

/** Mark the draft finalized after its handoff exists. Idempotent: a repeat
 *  call for the same handoff (or after self-heal) returns the finalized state. */
export async function finalizeDraftInTx(
  client: PoolClient,
  operatorRef: string,
  expectedRevision: number,
  handoffId: number,
): Promise<DraftState> {
  assertOperatorRef(operatorRef);
  const r = await client.query<Row>(
    `SELECT * FROM distribution.vehicle_handoff_drafts
      WHERE operator_ref = $1 FOR UPDATE`,
    [operatorRef],
  );
  const row = r.rows[0];
  if (!row) throw new HandoffNotFoundError("No draft");
  if (row.status === "finalized" && Number(row.finalized_handoff_id) === handoffId) {
    return toState(row);
  }
  if (row.status !== "active" || Number(row.revision) !== expectedRevision) {
    throw new DraftRevisionConflictError(toState(row));
  }
  const h = await client.query<{ id: number }>(
    `SELECT id FROM distribution.vehicle_handoffs
      WHERE id = $1 AND operation_key = $2`,
    [handoffId, draftOperationKey(Number(row.id), Number(row.revision))],
  );
  if (!h.rows.length) {
    throw new HandoffConflictError(
      "Handoff was not created from this draft revision",
    );
  }
  const u = await client.query<Row>(
    `UPDATE distribution.vehicle_handoff_drafts
        SET status = 'finalized', revision = revision + 1,
            finalized_handoff_id = $2, updated_at = NOW()
      WHERE id = $1 RETURNING *`,
    [row.id, handoffId],
  );
  return toState(u.rows[0]);
}

const DRAFT_KEY_RE = /^vehicle-handoff-draft:(\d+):(\d+)$/;

/**
 * Called inside the handoff-create transaction BEFORE createHandoffInTx when
 * the operationKey is a draft key. Locks the draft row (same lock the save /
 * discard paths take), so a delayed create cannot interleave with an edit or
 * discard:
 *   • a handoff already exists for this key → replay is allowed (idempotent);
 *   • otherwise the draft must still be active at exactly that revision, or
 *     the create is refused with 409 (edited/discarded/finalized meanwhile).
 * Returns a finisher that marks the draft finalized in the SAME transaction.
 */
export async function guardDraftCreateInTx(
  client: PoolClient,
  operationKey: string,
): Promise<((handoffId: number) => Promise<void>) | null> {
  const m = DRAFT_KEY_RE.exec(operationKey);
  if (!m) return null;
  const draftId = Number(m[1]);
  const revision = Number(m[2]);
  const r = await client.query<Row>(
    `SELECT * FROM distribution.vehicle_handoff_drafts WHERE id = $1 FOR UPDATE`,
    [draftId],
  );
  const row = r.rows[0];
  if (!row) throw new HandoffNotFoundError("Draft not found for operationKey");
  const existing = await client.query<{ id: number }>(
    `SELECT id FROM distribution.vehicle_handoffs WHERE operation_key = $1`,
    [operationKey],
  );
  const isCurrent =
    row.status === "active" && Number(row.revision) === revision;
  if (!existing.rows.length && !isCurrent) {
    throw new DraftRevisionConflictError(toState(row));
  }
  return async (handoffId: number) => {
    if (!isCurrent) return; // replay after finalize/self-heal — nothing to do
    await client.query(
      `UPDATE distribution.vehicle_handoff_drafts
          SET status = 'finalized', revision = revision + 1,
              finalized_handoff_id = $2, updated_at = NOW()
        WHERE id = $1`,
      [draftId, handoffId],
    );
  };
}
