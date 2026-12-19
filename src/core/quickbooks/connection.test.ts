import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Database } from "../../db/client";
import { loadConnectionView } from "./connection";

// These tests never create or change a row. They only read.
describe("loadConnectionView", () => {
  let database: Database | undefined;

  beforeAll(() => {
    database = createDb();
  });

  afterAll(async () => {
    await database?.close();
  });

  it("returns one of the three connection states when the database answers", async () => {
    if (!database) throw new Error("the database client was not created");
    const { db } = database;

    const view = await loadConnectionView(
      () => db,
      () => {},
    );

    expect(["not_connected", "connected", "needs_reconnect"]).toContain(
      view.state,
    );
  });

  it("returns the unavailable state, and logs the kind of error, when the database is down", async () => {
    // Nothing listens on port 1, so the connection is refused at once.
    const down = createDb(
      "postgres://nobody:down-test-password@127.0.0.1:1/none",
      {
        log: () => {},
      },
    );
    const logs: string[] = [];

    try {
      const view = await loadConnectionView(
        () => down.db,
        (m) => logs.push(m),
      );

      expect(view).toEqual({ state: "unavailable" });
    } finally {
      await down.close();
    }

    expect(logs).toHaveLength(1);
    // The code says what happened (the database refused the connection).
    expect(logs[0]).toContain("ECONNREFUSED");
    // The message and the URL stay out: they can carry the host, the user and the password.
    expect(logs[0]).not.toContain("down-test-password");
    expect(logs[0]).not.toContain("postgres://");
    expect(logs[0]).not.toContain("127.0.0.1");
  });
});
