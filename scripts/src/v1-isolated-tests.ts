/** Runs existing acceptance suites with ALL database destinations on loopback. */
import { spawnSync } from "node:child_process";
import { provisionLocalTestPostgres } from "./local-test-postgres";

const db = await provisionLocalTestPostgres();
try {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/DATABASE.*URL|BOT.*TOKEN|BOT.*KEY/.test(key)) delete env[key];
  }
  env.DATABASE_URL = db.url;
  env.VEHICLE_TEST_DATABASE_ADMIN_URL = db.url;
  const result = spawnSync("pnpm", ["--filter", "@workspace/api-server", "exec", "vitest", "run", ...process.argv.slice(2)], {
    env, stdio: "inherit",
  });
  process.exitCode = result.status ?? 1;
} finally {
  await db.stop();
}