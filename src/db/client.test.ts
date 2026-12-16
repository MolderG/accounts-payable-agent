import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createDb, type Database } from "./client";

// Integration test: needs the real Postgres from `docker compose up -d`
// (locally) or the service container (CI). The database is not mocked.
describe("createDb", () => {
  let database: Database | undefined;

  beforeAll(() => {
    database = createDb();
  });

  afterAll(async () => {
    await database?.close();
  });

  it("connects to Postgres through DATABASE_URL and runs select 1", async () => {
    if (!database) throw new Error("the database client was not created");

    const result = await database.db.execute(sql`select 1 as one`);

    expect(result.rows).toEqual([{ one: 1 }]);
  });
});
