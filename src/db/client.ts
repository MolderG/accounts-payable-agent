import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getEnv } from "@/core/env";

export function createDb(databaseUrl: string = getEnv().DATABASE_URL) {
  const pool = new Pool({ connectionString: databaseUrl });
  const db = drizzle({ client: pool });

  return { db, close: () => pool.end() };
}

export type Database = ReturnType<typeof createDb>;
