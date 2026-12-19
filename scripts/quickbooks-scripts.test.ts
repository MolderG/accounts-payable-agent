import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Runs the two QuickBooks scripts for real, with no .env and no DATABASE_URL. They must print
// one friendly line that names the missing variable, not a stack trace.

const tsxBin = path.resolve(
  import.meta.dirname,
  "..",
  "node_modules",
  ".bin",
  "tsx",
);

function run(script: string) {
  return spawnSync(tsxBin, [script], {
    encoding: "utf8",
    // No DATABASE_URL, no QuickBooks variables. PATH lets the local tsx binary find node;
    // HOME keeps a minimal environment.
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

    expect(result.error).toBeUndefined();
    expect(result.stdout).toBe("");
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(
      `${prefix} Invalid environment: DATABASE_URL missing or invalid. Copy .env.example to .env and set it.`,
    );
  });
});
