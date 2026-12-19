import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A guard for a security fix. The QuickBooks routes have no login until MOL-39, so the app must
// listen on 127.0.0.1 only. Without `-H`, `next dev` and `next start` listen on every network
// interface, and anyone on the same network could open the connect route.

const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as {
  scripts: Record<string, string>;
};

describe("package.json scripts", () => {
  it.each(["dev", "start"])("%s listens on 127.0.0.1 only", (name) => {
    expect(scripts[name]).toMatch(/(^|\s)-H 127\.0\.0\.1(\s|$)/);
  });

  it("runs the vendor sync with the .env file, like quickbooks:refresh", () => {
    expect(scripts["quickbooks:sync-vendors"]).toBe(
      "tsx --env-file=.env scripts/quickbooks-sync-vendors.ts",
    );
    expect(scripts["quickbooks:refresh"]).toBe(
      "tsx --env-file=.env scripts/quickbooks-refresh.ts",
    );
  });
});
