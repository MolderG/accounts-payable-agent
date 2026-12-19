import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import {
  CONNECTION_TIMEOUT_MS,
  createDb,
  getDb,
  type Database,
} from "./client";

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

describe("the connection timeout", () => {
  // Without a limit, a database that does not answer leaves the home page waiting forever.
  it("gives every connection attempt a limit of 5 seconds", async () => {
    const database = createDb();

    try {
      expect(CONNECTION_TIMEOUT_MS).toBe(5_000);
      expect(database.pool.options.connectionTimeoutMillis).toBe(5_000);
    } finally {
      await database.close();
    }
  });
});

describe("the pool error handler", () => {
  // An idle connection can fail while nobody is using it (the database restarts, the network
  // drops). pg then emits "error" on the pool, and without a listener Node crashes.
  it("logs the error and keeps the process alive", async () => {
    const logs: string[] = [];
    const url =
      "postgres://ap:pool-test-password@127.0.0.1:5432/accounts_payable";
    const database = createDb(url, { log: (message) => logs.push(message) });

    try {
      expect(() =>
        database.pool.emit(
          "error",
          new Error(
            "connection to postgres://ap:pool-test-password@127.0.0.1:5432/accounts_payable lost",
          ),
        ),
      ).not.toThrow();
    } finally {
      await database.close();
    }

    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("lost");
  });

  it("logs the error code when there is one, for example ECONNRESET", async () => {
    const logs: string[] = [];
    const database = createDb(undefined, {
      log: (message) => logs.push(message),
    });

    try {
      database.pool.emit(
        "error",
        Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }),
      );
    } finally {
      await database.close();
    }

    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("ECONNRESET");
  });

  it("never logs the database URL or its password", async () => {
    const logs: string[] = [];
    const url =
      "postgres://ap:pool-test-password@127.0.0.1:5432/accounts_payable";
    const database = createDb(url, { log: (message) => logs.push(message) });

    try {
      database.pool.emit(
        "error",
        new Error(`cannot use ${url} (password pool-test-password)`),
      );
    } finally {
      await database.close();
    }

    expect(logs).toHaveLength(1);
    expect(logs[0]).not.toContain(url);
    expect(logs[0]).not.toContain("pool-test-password");
  });
});

describe("getDb", () => {
  afterAll(async () => {
    // The shared pool belongs to the whole process. Close it and forget it.
    await getDb().close();
    delete (globalThis as { __apDatabase?: Database }).__apDatabase;
  });

  it("always returns the same pool", () => {
    expect(getDb()).toBe(getDb());
  });

  it("keeps the same pool when the module is loaded again, like a hot reload in next dev", async () => {
    const first = getDb();

    vi.resetModules();
    const reloaded = await import("./client");

    expect(reloaded.getDb()).toBe(first);
  });
});
