import { boolean, check, integer, pgTable, serial, text, timestamp, unique } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// Etiketka brendlari. «Oddiy» etiketka brendsiz — ro'yxatda yozuv yo'q.
// Kanonik DDL bot init_db + API init-db.ts bilan bir xil (schema-drift nazorati).
export const labelBrandsTable = pgTable(
  "label_brands",
  {
    id: serial("id").primaryKey(),
    name: text("name").notNull(),
    phones: text("phones").notNull().default(""),
    language: text("language").notNull().default("uz"),
    sortOrder: integer("sort_order").notNull().default(0),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("label_brands_name_key").on(t.name),
    check("label_brands_language_check", sql`${t.language} IN ('uz','ky')`),
  ],
);

// Partiyaga tanlangan brend nusxasi — qayta chop etish o'sha matn bilan chiqadi.
export const batchLabelBrandsTable = pgTable(
  "batch_label_brands",
  {
    batchCode: text("batch_code").primaryKey(),
    brandId: integer("brand_id").references(() => labelBrandsTable.id, { onDelete: "set null" }),
    brandName: text("brand_name").notNull(),
    phones: text("phones").notNull().default(""),
    language: text("language").notNull().default("uz"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("batch_label_brands_language_check", sql`${t.language} IN ('uz','ky')`)],
);

export type LabelBrand = typeof labelBrandsTable.$inferSelect;
