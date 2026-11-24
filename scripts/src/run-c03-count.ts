import { spawnSync } from "node:child_process";
import { provisionLocalTestPostgres } from "./local-test-postgres";

const db = await provisionLocalTestPostgres();
try {
  const result = spawnSync("python", [".local/ops/c03_count_20261124.py", ...process.argv.slice(2)], {
    cwd: process.cwd().endsWith("/scripts") ? ".." : process.cwd(),
    env: { ...process.env, COUNT_LOCAL_URL: db.url },
    stdio: "inherit",
  });
  process.exitCode = result.status ?? 1;
} finally {
  await db.stop();
}
