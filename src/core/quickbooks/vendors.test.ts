import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { createDb, type Database } from "../../db/client";
import { quickbooksConnections, vendors } from "../../db/schema";
import type { QuickBooksConfig } from "./config";
import { saveConnection } from "./connection";
import { QuickBooksResponseError, QuickBooksUnavailableError } from "./errors";
import { PAGE_SIZE } from "./api";
import countFixture from "./testing/vendor-count.sandbox.json";
import queryFixture from "./testing/vendor-query.sandbox.json";
import {
  createFakeIntuit,
  queryOf,
  vendorQueryHandler,
} from "./testing/fake-intuit";
import { mapVendors, syncVendors, totalsMatch } from "./vendors";

// Integration tests: a real PostgreSQL (docker compose up -d, pnpm db:migrate) and a fake
// Intuit. The vendors come from a real answer of the Intuit sandbox (testing/README.md). Every
// test uses its own company ids (`test-…`) and deletes only those rows: the same table holds the
// real vendors of the sandbox company.

const START = new Date("2024-03-01T12:00:00.000Z");
const CONFIG: QuickBooksConfig = {
  clientId: "test-client-id",
  clientSecret: "test-client-secret",
  redirectUri: "http://localhost:3000/api/quickbooks/callback",
  encryptionKey: Buffer.alloc(32, 9),
};

type SandboxVendor = Record<string, unknown> & { Id: string };
const SANDBOX = queryFixture.QueryResponse.Vendor as SandboxVendor[];
const FIXTURE_TOTAL = countFixture.QueryResponse.totalCount;

/** A copy of one real sandbox vendor with a new Id, to build lists longer than the sandbox has. */
const clone = (n: number): SandboxVendor => ({
  ...SANDBOX[0],
  Id: `9${String(n).padStart(5, "0")}`,
  DisplayName: `Synthetic vendor ${n}`,
});

describe("the recorded Intuit sandbox answer", () => {
  it("is what the tests think it is", () => {
    expect(SANDBOX).toHaveLength(FIXTURE_TOTAL);
    expect(SANDBOX.length).toBeGreaterThan(1);
  });
});

describe("mapVendors", () => {
  it("keeps the listed fields of every real sandbox vendor, and nothing else", () => {
    const mapped = mapVendors(SANDBOX);

    expect(mapped).toHaveLength(SANDBOX.length);
    for (const record of mapped) {
      expect(Object.keys(record).sort()).toEqual([
        "active",
        "companyName",
        "displayName",
        "email",
        "quickbooksId",
        "quickbooksUpdatedAt",
        "syncToken",
      ]);
    }
    expect(mapped[0]).toEqual({
      quickbooksId: SANDBOX[0].Id,
      syncToken: "0",
      displayName: "Books by Bessie",
      companyName: "Books by Bessie",
      email: "Books@Intuit.com",
      active: true,
      // 2026-11-17T11:13:46-08:00
      quickbooksUpdatedAt: new Date("2026-11-17T19:13:46.000Z"),
    });
  });

  it("uses null for a missing company name or email", () => {
    const [record] = mapVendors([
      {
        Id: "1",
        SyncToken: "0",
        DisplayName: "No extras",
        Active: true,
        PrimaryEmailAddr: { Address: "  " },
        MetaData: { LastUpdatedTime: "2026-11-17T11:13:46-08:00" },
      },
    ]);

    expect(record.companyName).toBeNull();
    expect(record.email).toBeNull();
  });

  it("does not let the sensitive fields of a vendor through", () => {
    const sensitive = {
      ...SANDBOX[0],
      TaxIdentifier: "99-9999999",
      AcctNum: "ACCT-123456",
      BankAccountNumber: "BANK-000111",
    };

    const text = JSON.stringify(mapVendors([sensitive]));

    for (const value of [
      "99-9999999",
      "ACCT-123456",
      "BANK-000111",
      "15 Main St.",
      "(650) 555-7745",
    ]) {
      expect(text).not.toContain(value);
    }
  });

  it.each([
    ["no Id", { SyncToken: "0", DisplayName: "x", Active: true }],
    ["Active as text", { ...SANDBOX[0], Active: "true" }],
    [
      "a date that is not a date",
      { ...SANDBOX[0], MetaData: { LastUpdatedTime: "yesterday" } },
    ],
    ["a number for Id", { ...SANDBOX[0], Id: 5 }],
  ])("fails with fixed text for a vendor with %s", (_name, item) => {
    expect(() => mapVendors([item])).toThrow(
      new QuickBooksResponseError(
        "Intuit sent a vendor in an unexpected format.",
      ),
    );
  });

  it("fails when the same vendor comes twice", () => {
    expect(() => mapVendors([SANDBOX[0], SANDBOX[0]])).toThrow(
      QuickBooksResponseError,
    );
  });
});

describe("syncVendors in PostgreSQL", () => {
  let database: Database | undefined;
  const realms: string[] = [];
  let current = START;

  const db = () => {
    if (!database) throw new Error("the database client was not created");
    return database.db;
  };

  beforeAll(() => {
    database = createDb();
  });

  afterEach(async () => {
    // Only the rows this test created.
    if (realms.length > 0) {
      await db().delete(vendors).where(inArray(vendors.realmId, realms));
      await db()
        .delete(quickbooksConnections)
        .where(inArray(quickbooksConnections.realmId, realms));
    }
    realms.length = 0;
    current = START;
  });

  afterAll(async () => {
    await database?.close();
  });

  async function connect() {
    const realmId = `test-${randomUUID()}`;
    realms.push(realmId);
    await saveConnection(
      { db: db(), config: CONFIG, now: () => START },
      realmId,
      {
        accessToken: "test-access-token",
        refreshToken: "test-refresh-token",
        accessTokenExpiresAt: new Date(START.getTime() + 60 * 60_000),
        refreshTokenExpiresAt: new Date(START.getTime() + 100 * 86_400_000),
        refreshTokenHardExpiresAt: null,
      },
    );
    return realmId;
  }

  const deps = (intuit: ReturnType<typeof createFakeIntuit>) => ({
    db: db(),
    config: CONFIG,
    fetch: intuit.fetch,
    now: () => current,
  });

  const rowsOf = (realmId: string) =>
    db().select().from(vendors).where(eq(vendors.realmId, realmId));

  it("saves every vendor of the recorded answer and reports the three numbers", async () => {
    const realmId = await connect();
    const intuit = createFakeIntuit(vendorQueryHandler({ vendors: SANDBOX }));

    const report = await syncVendors(deps(intuit), realmId);

    expect(report).toEqual({
      quickbooksTotal: FIXTURE_TOTAL,
      read: FIXTURE_TOTAL,
      readActive: FIXTURE_TOTAL,
      readInactive: 0,
      inDatabase: FIXTURE_TOTAL,
      onlyInDatabase: 0,
      created: FIXTURE_TOTAL,
      changed: 0,
      unchanged: 0,
      saved: true,
    });
    expect(totalsMatch(report)).toBe(true);
    expect(await rowsOf(realmId)).toHaveLength(FIXTURE_TOTAL);
  });

  it("does not duplicate on a second run: 0 new, 0 changed, same number of rows", async () => {
    const realmId = await connect();
    const intuit = createFakeIntuit(vendorQueryHandler({ vendors: SANDBOX }));
    await syncVendors(deps(intuit), realmId);
    const before = await rowsOf(realmId);
    current = new Date(START.getTime() + 60_000);

    const second = await syncVendors(deps(intuit), realmId);

    expect(second).toMatchObject({
      created: 0,
      changed: 0,
      unchanged: FIXTURE_TOTAL,
      inDatabase: FIXTURE_TOTAL,
      saved: true,
    });
    const after = await rowsOf(realmId);
    expect(after).toHaveLength(FIXTURE_TOTAL);
    // Not even updated_at moved: an unchanged vendor is not written.
    expect(new Set(after.map((row) => row.id))).toEqual(
      new Set(before.map((row) => row.id)),
    );
    expect(after.map((row) => row.updatedAt.getTime())).toEqual(
      before.map((row) => row.updatedAt.getTime()),
    );
  });

  it("counts a vendor with a new SyncToken as changed, and updates it", async () => {
    const realmId = await connect();
    await syncVendors(
      deps(createFakeIntuit(vendorQueryHandler({ vendors: SANDBOX }))),
      realmId,
    );
    const edited = SANDBOX.map((vendor, index) =>
      index === 0
        ? { ...vendor, SyncToken: "1", DisplayName: "Renamed in QuickBooks" }
        : vendor,
    );
    current = new Date(START.getTime() + 60_000);

    const report = await syncVendors(
      deps(createFakeIntuit(vendorQueryHandler({ vendors: edited }))),
      realmId,
    );

    expect(report).toMatchObject({
      created: 0,
      changed: 1,
      unchanged: FIXTURE_TOTAL - 1,
    });
    const rows = await rowsOf(realmId);
    expect(rows).toHaveLength(FIXTURE_TOTAL);
    const row = rows.find((r) => r.quickbooksId === SANDBOX[0].Id);
    expect(row).toMatchObject({
      syncToken: "1",
      displayName: "Renamed in QuickBooks",
    });
    expect(row?.updatedAt).toEqual(current);
  });

  it("saves inactive vendors too", async () => {
    // The sandbox company has no inactive vendor, so this one is a copy of a real vendor with
    // Active set to false, to prove the copy keeps them.
    const realmId = await connect();
    const withInactive = [{ ...clone(1), Active: false }, ...SANDBOX];
    const intuit = createFakeIntuit(
      vendorQueryHandler({ vendors: withInactive }),
    );

    const report = await syncVendors(deps(intuit), realmId);

    expect(report).toMatchObject({
      read: FIXTURE_TOTAL + 1,
      readActive: FIXTURE_TOTAL,
      readInactive: 1,
    });
    const inactive = (await rowsOf(realmId)).filter((row) => !row.active);
    expect(inactive).toHaveLength(1);
  });

  it("keeps the sensitive fields of the vendor out of the database", async () => {
    const realmId = await connect();
    const intuit = createFakeIntuit(vendorQueryHandler({ vendors: SANDBOX }));
    await syncVendors(deps(intuit), realmId);

    // The raw table as JSON, written in SQL with no help from the app.
    const raw = await db().execute(
      sql`select row_to_json(v)::text as row from vendors v where realm_id = ${realmId}`,
    );
    const everything = raw.rows.map((r) => String(r.row)).join("\n");

    // These values are in the recorded answer, and must not reach the table.
    expect(JSON.stringify(SANDBOX)).toContain("7653412"); // an AcctNum
    expect(JSON.stringify(SANDBOX)).toContain("15 Main St."); // a BillAddr
    for (const value of [
      "7653412",
      "15 Main St.",
      "(650) 555-7745",
      "V4IDPseudonym",
      "00209809f6ae2fb0",
    ]) {
      expect(everything).not.toContain(value);
    }
    expect(everything).not.toContain("test-access-token");
  });

  it("keeps a row that QuickBooks does not send and reports it as only in the database", async () => {
    const realmId = await connect();
    await db().insert(vendors).values({
      realmId,
      quickbooksId: "only-here",
      syncToken: "0",
      displayName: "Only in the database",
      active: true,
      quickbooksUpdatedAt: START,
    });
    const intuit = createFakeIntuit(vendorQueryHandler({ vendors: SANDBOX }));

    const report = await syncVendors(deps(intuit), realmId);

    expect(report).toMatchObject({
      quickbooksTotal: FIXTURE_TOTAL,
      read: FIXTURE_TOTAL,
      inDatabase: FIXTURE_TOTAL + 1,
      onlyInDatabase: 1,
      created: FIXTURE_TOTAL,
    });
    expect(await rowsOf(realmId)).toHaveLength(FIXTURE_TOTAL + 1);
  });

  it("keeps two companies apart, even with the same vendor Id", async () => {
    const first = await connect();
    const second = await connect();
    const intuit = createFakeIntuit(vendorQueryHandler({ vendors: SANDBOX }));

    await syncVendors(deps(intuit), first);
    const report = await syncVendors(deps(intuit), second);

    expect(report.created).toBe(FIXTURE_TOTAL);
    expect(await rowsOf(first)).toHaveLength(FIXTURE_TOTAL);
    expect(await rowsOf(second)).toHaveLength(FIXTURE_TOTAL);
  });

  it("reads a second page when the first has 1000 and saves all of them", async () => {
    const realmId = await connect();
    const many = Array.from({ length: PAGE_SIZE + 3 }, (_, i) => clone(i + 1));
    const intuit = createFakeIntuit(vendorQueryHandler({ vendors: many }));

    const report = await syncVendors(deps(intuit), realmId);

    expect(report).toMatchObject({
      quickbooksTotal: PAGE_SIZE + 3,
      read: PAGE_SIZE + 3,
      inDatabase: PAGE_SIZE + 3,
    });
    expect(
      intuit.calls.filter((call) => queryOf(call).startsWith("SELECT *")),
    ).toHaveLength(2);
  });

  it("saves nothing when page 2 fails", async () => {
    const realmId = await connect();
    const many = Array.from({ length: PAGE_SIZE + 3 }, (_, i) => clone(i + 1));
    const paging = vendorQueryHandler({ vendors: many });
    const intuit = createFakeIntuit((call, n) =>
      queryOf(call).includes("STARTPOSITION 1001")
        ? { status: 500, body: { Fault: { type: "SYSTEM" } } }
        : paging(call, n),
    );

    await expect(syncVendors(deps(intuit), realmId)).rejects.toThrow(
      QuickBooksUnavailableError,
    );

    expect(await rowsOf(realmId)).toHaveLength(0);
  });

  it("reports a difference and saves nothing when the total does not match what was read", async () => {
    const realmId = await connect();
    const intuit = createFakeIntuit(
      vendorQueryHandler({ vendors: SANDBOX, totalCount: FIXTURE_TOTAL + 1 }),
    );

    const report = await syncVendors(deps(intuit), realmId);

    expect(report).toMatchObject({
      quickbooksTotal: FIXTURE_TOTAL + 1,
      read: FIXTURE_TOTAL,
      created: 0,
      saved: false,
    });
    expect(totalsMatch(report)).toBe(false);
    expect(await rowsOf(realmId)).toHaveLength(0);
  });

  it("makes only GET requests to Intuit, and sends the saved access token", async () => {
    const realmId = await connect();
    const intuit = createFakeIntuit(vendorQueryHandler({ vendors: SANDBOX }));

    await syncVendors(deps(intuit), realmId);

    expect(intuit.calls.length).toBeGreaterThanOrEqual(2);
    for (const call of intuit.calls) {
      expect(call.method).toBe("GET");
      expect(call.headers.get("authorization")).toBe(
        "Bearer test-access-token",
      );
    }
  });
});
