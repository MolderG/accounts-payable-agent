import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "drizzle-kit";
import { getEnv } from "./src/core/env";

// Load .env into process.env without overriding variables that are already set. A missing
// .env is fine: DATABASE_URL must then come from the shell. Any other problem, such as an
// unreadable file, must show up, so only ENOENT is ignored. (process.loadEnvFile reports
// ENOENT even for an unreadable file, so the file is read and parsed here to keep the real error.)
try {
  const values = parseEnv(readFileSync(".env", "utf8"));
  for (const [key, value] of Object.entries(values)) process.env[key] ??= value;
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: getEnv().DATABASE_URL },
});
