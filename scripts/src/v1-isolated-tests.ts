/** Runs existing acceptance suites with ALL database destinations on loopback. */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { provisionLocalTestPostgres } from "./local-test-postgres";

const db = await provisionLocalTestPostgres();
try {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/DATABASE.*URL|BOT.*TOKEN|BOT.*KEY/.test(key)) delete env[key];
  }
  env.DATABASE_URL = db.url;
  env.VEHICLE_TEST_DATABASE_ADMIN_URL = db.url;
  env.TELEGRAM_BOT_TOKEN = "123456:LOCAL_TEST_ONLY";
  env.VEHICLE_DISTRIBUTION_SCHEMA_APPROVED = "1";
  env.PRODUCTION_LABELS_SCHEMA_APPROVED = "1";
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  // Some older schema-isolated suites clone public tables or call catalog
  // propagation. Build that baseline locally, never borrow production tables.
  for (const [cwd, command, args] of [
    [path.join(root, "artifacts/telegram-bot"), "python", ["-c", "from bot.database import init_db; init_db()"]],
    [path.join(root, "artifacts/distribution-bot"), "python", ["-c", "import main; main.init_db()"]],
    [root, "pnpm", ["--filter", "@workspace/api-server", "exec", "tsx", "src/run-init-db.ts"]],
  ] as const) {
    const setup = spawnSync(command, [...args], { cwd, env, stdio: "inherit" });
    if (setup.status !== 0) throw new Error(`Local test baseline failed: ${command}`);
  }
  const result = spawnSync("pnpm", ["--filter", "@workspace/api-server", "exec", "vitest", "run", ...process.argv.slice(2)], {
    env, stdio: "inherit",
  });
  process.exitCode = result.status ?? 1;
} finally {
  await db.stop();
}