import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { defineConfig } from "vitest/config";

// Load .env into process.env without overriding variables that are already set (for example
// the ones the CI job sets). A missing .env is fine: tests that need a variable then fail with
// a clear message that names it. Any other problem, such as an unreadable file, must show up,
// so only ENOENT is ignored. (process.loadEnvFile reports ENOENT even for an unreadable file,
// so the file is read and parsed here to keep the real error.)
try {
  const values = parseEnv(readFileSync(".env", "utf8"));
  for (const [key, value] of Object.entries(values)) process.env[key] ??= value;
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
