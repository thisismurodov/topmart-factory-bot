/** Synthetic data only. This does not read or certify production backups. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import pg from "pg";
import { provisionLocalTestPostgres } from "./local-test-postgres";

const db = await provisionLocalTestPostgres();
const tmp = mkdtempSync(path.join(os.tmpdir(), "v1-restore-"));
const client = new pg.Client({ connectionString: db.url });
let restored: pg.Client | undefined;
try {
  const bin = readdirSync("/nix/store").filter(x => /-postgresql-16(?:\.|$)/.test(x))
    .map(x => path.join("/nix/store", x, "bin"))
    .find(x => existsSync(path.join(x, "pg_dump")))!;
  await client.connect();
  await client.query(`CREATE TABLE acceptance_ledger(id serial primary key, amount numeric(18,3));
    INSERT INTO acceptance_ledger(amount) VALUES (100.125),(-40.025),(2.500);`);
  const before = await client.query("SELECT * FROM acceptance_ledger ORDER BY id");
  const dump = path.join(tmp, "synthetic.dump");
  execFileSync(path.join(bin, "pg_dump"), ["-Fc", "-d", db.url, "-f", dump]);
  await client.query("CREATE DATABASE v1_restore");
  const url = new URL(db.url); url.pathname = "/v1_restore";
  execFileSync(path.join(bin, "pg_restore"), ["--exit-on-error", "-d", url.toString(), dump]);
  restored = new pg.Client({ connectionString: url.toString() });
  await restored.connect();
  const after = await restored.query("SELECT * FROM acceptance_ledger ORDER BY id");
  if (JSON.stringify(before.rows) !== JSON.stringify(after.rows)) throw Error("Restore data mismatch");
  const next = await restored.query("INSERT INTO acceptance_ledger(amount) VALUES (1) RETURNING id");
  if (next.rows[0].id !== 4) throw Error("Restore sequence mismatch");
  console.log("PASS: synthetic backup/restore preserved rows, numeric precision and sequence. Production backup NOT verified.");
} finally {
  await restored?.end();
  await client.end();
  await db.stop();
  rmSync(tmp, { recursive: true, force: true });
}