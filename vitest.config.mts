import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

// Load DATABASE_URL from .env into process.env without overriding a variable that is already
// set (for example the one the CI job sets). Only DATABASE_URL is loaded, on purpose: .env also
// holds real QuickBooks and OpenRouter credentials, and no test may ever read them. Tests pass
// their own placeholder config. A missing .env is fine: the tests that need the database then
// fail with a clear message that names the variable. Any other problem, such as an unreadable
// file, must show up, so only ENOENT is ignored. (process.loadEnvFile reports ENOENT even for
// an unreadable file, so the file is read and parsed here to keep the real error.)
const LOADED_FOR_TESTS = ["DATABASE_URL"];

try {
  const values = parseEnv(readFileSync(".env", "utf8"));
  for (const key of LOADED_FOR_TESTS) {
    if (values[key] !== undefined) process.env[key] ??= values[key];
  }
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.ts"],
  },
});
