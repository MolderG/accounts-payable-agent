import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getEnv } from "@/core/env";
import { describeError } from "@/core/error-kind";

export type Db = NodePgDatabase;

// How long to wait for a connection. Without a limit, a database that does not answer would
// leave the page waiting forever.
export const CONNECTION_TIMEOUT_MS = 5_000;

export type CreateDbOptions = {
  /** Where pool errors are written. Defaults to the console. */
  log?: (message: string) => void;
};

export function createDb(
  databaseUrl: string = getEnv().DATABASE_URL,
  { log = (message) => console.error(message) }: CreateDbOptions = {},
) {
  const pool = new Pool({
    connectionString: databaseUrl,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
  });

  // pg emits "error" on the pool when an idle connection fails, for example when the database
  // restarts. With no listener, Node ends the process. The log never shows the URL or the
  // password, even when the error message happens to contain them.
  pool.on("error", (error) => {
    log(
      `[db] An idle database connection failed (${describeError(error)}): ${redact(error.message, databaseUrl)}`,
    );
  });

  const db: Db = drizzle({ client: pool });

  return { db, pool, close: () => pool.end() };
}

export type Database = ReturnType<typeof createDb>;

function redact(message: string, databaseUrl: string): string {
  let safe = message.replaceAll(databaseUrl, "[database url]");
  try {
    const { password } = new URL(databaseUrl);
    if (password)
      safe = safe.replaceAll(decodeURIComponent(password), "[password]");
  } catch {
    // An unparsable URL has no password to hide. The whole URL was replaced above.
  }
  return safe;
}

// One pool for the whole process. It is kept on `globalThis` because `next dev` loads the
// modules again after every change, and each load would otherwise open another pool until
// Postgres runs out of connections.
const globalForDb = globalThis as { __apDatabase?: Database };

export function getDb(): Database {
  globalForDb.__apDatabase ??= createDb();
  return globalForDb.__apDatabase;
}
