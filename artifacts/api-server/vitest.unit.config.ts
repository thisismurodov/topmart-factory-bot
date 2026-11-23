import { defineConfig } from "vitest/config";

// Mock-only tests: deliberately no database setup or inherited integration hooks.
export default defineConfig({
  test: { include: ["test/**/*.unit.test.ts"], environment: "node" },
});
