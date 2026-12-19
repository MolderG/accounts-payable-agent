import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// Runs the two QuickBooks scripts for real, with no .env and no DATABASE_URL. They must print
// one friendly line that names the missing variable, not a stack trace.

function run(script: string) {
  return spawnSync("pnpm", ["exec", "tsx", script], {
    encoding: "utf8",
    // No DATABASE_URL, no QuickBooks variables. PATH and HOME are enough to start pnpm.
    env: { NODE_ENV: "test", PATH: process.env.PATH, HOME: process.env.HOME },
    timeout: 60_000,
  });
}

describe.each([
  ["scripts/quickbooks-refresh.ts", "Not renewed."],
  ["scripts/quickbooks-sync-vendors.ts", "Vendors not synced."],
])("%s without DATABASE_URL", (script, prefix) => {
  it("shows a friendly message and exits with 1", () => {
    const result = run(script);

    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(
      `${prefix} Invalid environment: DATABASE_URL missing or invalid. Copy .env.example to .env and set it.`,
    );
  });
});
