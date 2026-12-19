import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { createDb, type Database } from "../../db/client";
import { quickbooksConnections } from "../../db/schema";
import type { QuickBooksConfig } from "./config";
import { getConnection, saveConnection } from "./connection";
import { TokenCryptoError } from "./crypto";
import {
  InvalidGrantError,
  NeedsReconnectError,
  NotConnectedError,
  QuickBooksUnavailableError,
  TokenRequestError,
} from "./errors";
import type { TokenSet } from "./oauth";
import {
  createFakeIntuit,
  errorReply,
  tokenReply,
} from "./testing/fake-intuit";
import { forceRefresh, getAccessToken } from "./tokens";

// Integration tests: they need the real Postgres from `docker compose up -d` with the
// migrations applied (`pnpm db:migrate`). Intuit is always a fake. Every test uses its own
// company ids (`test-…`), deletes only those rows and never touches any other row, because the
// same table holds the real connection of the person running the tests. The fixed clock is in
// the past, so a row left behind by a crashed test never looks newer than a real connection.

const MINUTE = 60_000;
const START = new Date("2024-03-01T12:00:00.000Z");
const KEY = Buffer.alloc(32, 9);
const OTHER_KEY = Buffer.alloc(32, 10);

// Placeholder values only. None of them is a real credential.
const CONFIG: QuickBooksConfig = {
  clientId: "test-client-id",
  clientSecret: "test-client-secret",
  redirectUri: "http://localhost:3000/api/quickbooks/callback",
  encryptionKey: KEY,
};

describe("QuickBooks tokens in PostgreSQL", () => {
  let database: Database | undefined;
  const realms: string[] = [];
  let current = START;

  const clock = () => current;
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

  /** Saves a connection for a new test company. The access token lasts `accessMinutes` more. */
  async function connect(
    accessMinutes: number,
    overrides: Partial<TokenSet> = {},
    key: Buffer = KEY,
  ) {
    const realmId = `test-${randomUUID()}`;
    realms.push(realmId);
    await saveConnection(
      { db: db(), config: { ...CONFIG, encryptionKey: key }, now: clock },
      realmId,
      {
        accessToken: "old-access-token",
        refreshToken: "old-refresh-token",
        accessTokenExpiresAt: new Date(
          START.getTime() + accessMinutes * MINUTE,
        ),
        refreshTokenExpiresAt: new Date(
          START.getTime() + 100 * 24 * 60 * MINUTE,
        ),
        refreshTokenHardExpiresAt: null,
        ...overrides,
      },
    );
    return realmId;
  }

  const deps = (
    intuit: ReturnType<typeof createFakeIntuit>,
    timeoutMs?: number,
  ) => ({
    db: db(),
    config: CONFIG,
    fetch: intuit.fetch,
    now: clock,
    timeoutMs,
  });

  const row = async (realmId: string) => {
    const found = await getConnection(db(), realmId);
    if (!found) throw new Error(`no row for ${realmId}`);
    return found;
  };

  describe("what the database holds", () => {
    it("keeps both tokens only as ciphertext", async () => {
      const realmId = await connect(60);

      const saved = await row(realmId);
      const everything = JSON.stringify(saved);

      expect(saved.accessTokenEncrypted).toMatch(/^v1\./);
      expect(saved.refreshTokenEncrypted).toMatch(/^v1\./);
      expect(everything).not.toContain("old-access-token");
      expect(everything).not.toContain("old-refresh-token");
      // The same check on the raw table, written in SQL, with no help from the app.
      const raw = await db().execute(
        sql`select count(*)::int as n from quickbooks_connections
            where realm_id = ${realmId}
              and (access_token_encrypted like '%old-access-token%'
                or refresh_token_encrypted like '%old-refresh-token%')`,
      );
      expect(raw.rows[0]).toEqual({ n: 0 });
    });

    it("gives the access token back from a fresh row without calling Intuit", async () => {
      const realmId = await connect(60);
      const intuit = createFakeIntuit(() => tokenReply());

      const token = await getAccessToken(realmId, deps(intuit));

      expect(token).toBe("old-access-token");
      expect(intuit.calls).toHaveLength(0);
    });

    it("fails with the wrong key and does not call Intuit", async () => {
      const realmId = await connect(60);
      const intuit = createFakeIntuit(() => tokenReply());

      await expect(
        getAccessToken(realmId, {
          ...deps(intuit),
          config: { ...CONFIG, encryptionKey: OTHER_KEY },
        }),
      ).rejects.toBeInstanceOf(TokenCryptoError);
      expect(intuit.calls).toHaveLength(0);
    });

    it("fails with the wrong key when the token is old too, before it calls Intuit", async () => {
      const realmId = await connect(1);
      const intuit = createFakeIntuit(() => tokenReply());

      await expect(
        getAccessToken(realmId, {
          ...deps(intuit),
          config: { ...CONFIG, encryptionKey: OTHER_KEY },
        }),
      ).rejects.toBeInstanceOf(TokenCryptoError);
      expect(intuit.calls).toHaveLength(0);
    });

    it("fails when the stored data was changed", async () => {
      const realmId = await connect(60);
      const saved = await row(realmId);
      const [version, iv, tag, data] = saved.accessTokenEncrypted.split(".");
      const changed = [
        version,
        iv,
        tag,
        (data[0] === "A" ? "B" : "A") + data.slice(1),
      ].join(".");
      await db()
        .update(quickbooksConnections)
        .set({ accessTokenEncrypted: changed })
        .where(eq(quickbooksConnections.realmId, realmId));
      const intuit = createFakeIntuit(() => tokenReply());

      await expect(
        getAccessToken(realmId, deps(intuit)),
      ).rejects.toBeInstanceOf(TokenCryptoError);
    });

    it("fails when a value was copied from the row of another company", async () => {
      const realmA = await connect(60, { accessToken: "token-of-company-a" });
      const realmB = await connect(60, { accessToken: "token-of-company-b" });
      const a = await row(realmA);
      await db()
        .update(quickbooksConnections)
        .set({ accessTokenEncrypted: a.accessTokenEncrypted })
        .where(eq(quickbooksConnections.realmId, realmB));
      const intuit = createFakeIntuit(() => tokenReply());

      await expect(getAccessToken(realmB, deps(intuit))).rejects.toBeInstanceOf(
        TokenCryptoError,
      );
      // The untouched company still works.
      await expect(getAccessToken(realmA, deps(intuit))).resolves.toBe(
        "token-of-company-a",
      );
    });

    it("fails when the refresh token was moved into the access token column", async () => {
      const realmId = await connect(60);
      const saved = await row(realmId);
      await db()
        .update(quickbooksConnections)
        .set({ accessTokenEncrypted: saved.refreshTokenEncrypted })
        .where(eq(quickbooksConnections.realmId, realmId));
      const intuit = createFakeIntuit(() => tokenReply());

      await expect(
        getAccessToken(realmId, deps(intuit)),
      ).rejects.toBeInstanceOf(TokenCryptoError);
    });

    it("refuses a status other than connected or needs_reconnect", async () => {
      const realmId = await connect(60);

      await expect(
        db()
          .update(quickbooksConnections)
          .set({ status: "anything-else" as never })
          .where(eq(quickbooksConnections.realmId, realmId)),
      ).rejects.toThrow();
    });
  });

  describe("when there is no usable connection", () => {
    it("says so for a company that was never connected, without calling Intuit", async () => {
      const intuit = createFakeIntuit(() => tokenReply());

      await expect(
        getAccessToken(`test-${randomUUID()}`, deps(intuit)),
      ).rejects.toBeInstanceOf(NotConnectedError);
      expect(intuit.calls).toHaveLength(0);
    });
  });

  describe("renewal", () => {
    it.each([
      ["more than 5 minutes left", 5 * MINUTE + 1000, false],
      ["exactly 5 minutes left", 5 * MINUTE, true],
      ["less than 5 minutes left", 5 * MINUTE - 1000, true],
      ["an access token that already expired", -MINUTE, true],
    ])("with %s", async (_name, leftMs, renews) => {
      const realmId = await connect(leftMs / MINUTE);
      const intuit = createFakeIntuit(() =>
        tokenReply({ access_token: "new-access-token" }),
      );

      const token = await getAccessToken(realmId, deps(intuit));

      expect(intuit.calls).toHaveLength(renews ? 1 : 0);
      expect(token).toBe(renews ? "new-access-token" : "old-access-token");
    });

    it("renews an access token that has less than 5 minutes left and saves the new refresh token", async () => {
      const realmId = await connect(4);
      const intuit = createFakeIntuit(() =>
        tokenReply({
          access_token: "new-access-token",
          refresh_token: "new-refresh-token",
        }),
      );
      current = new Date(START.getTime() + MINUTE);

      const token = await getAccessToken(realmId, deps(intuit));

      expect(token).toBe("new-access-token");
      // It sent the refresh token that was stored.
      expect(intuit.calls[0].form.get("refresh_token")).toBe(
        "old-refresh-token",
      );
      const saved = await row(realmId);
      expect(saved.status).toBe("connected");
      expect(saved.accessTokenExpiresAt).toEqual(
        new Date(current.getTime() + 3600 * 1000),
      );
      expect(saved.refreshTokenExpiresAt).toEqual(
        new Date(current.getTime() + 8640000 * 1000),
      );
      expect(saved.refreshTokenHardExpiresAt).toEqual(
        new Date(current.getTime() + 157680000 * 1000),
      );
      expect(saved.updatedAt).toEqual(current);
      // The new values are stored encrypted, and the connection date is not moved.
      expect(JSON.stringify(saved)).not.toContain("new-access-token");
      expect(JSON.stringify(saved)).not.toContain("new-refresh-token");
      expect(saved.connectedAt).toEqual(START);

      // The next renewal uses the refresh token that was saved, not the old one.
      current = new Date(current.getTime() + 59 * MINUTE);
      const second = createFakeIntuit(() =>
        tokenReply({
          access_token: "newer-access-token",
          refresh_token: "newer-refresh-token",
        }),
      );
      await getAccessToken(realmId, deps(second));
      expect(second.calls[0].form.get("refresh_token")).toBe(
        "new-refresh-token",
      );
    });

    it("makes one call to Intuit when several renewals start at the same time", async () => {
      const realmId = await connect(1);
      const intuit = createFakeIntuit(async () => {
        // Slow enough that every caller reaches the lock while the first one is still renewing.
        await new Promise((resolve) => setTimeout(resolve, 200));
        return tokenReply({
          access_token: "new-access-token",
          refresh_token: "new-refresh-token",
        });
      });

      const tokens = await Promise.all(
        Array.from({ length: 5 }, () => getAccessToken(realmId, deps(intuit))),
      );

      expect(intuit.calls).toHaveLength(1);
      expect(tokens).toEqual(Array(5).fill("new-access-token"));
    });

    it("forces a renewal even when the access token is still fresh", async () => {
      const realmId = await connect(50);
      const intuit = createFakeIntuit(() =>
        tokenReply({
          access_token: "new-access-token",
          refresh_token: "new-refresh-token",
        }),
      );
      current = new Date(START.getTime() + 10 * MINUTE);

      const report = await forceRefresh(deps(intuit), realmId);

      expect(intuit.calls).toHaveLength(1);
      expect(report.before.accessTokenExpiresAt).toEqual(
        new Date(START.getTime() + 50 * MINUTE),
      );
      expect(report.after.accessTokenExpiresAt).toEqual(
        new Date(current.getTime() + 3600 * 1000),
      );
      expect(report.after.updatedAt).toEqual(current);
      // The report holds times only, never a token.
      expect(JSON.stringify(report)).not.toMatch(/token-/);
      expect(await getAccessToken(realmId, deps(intuit))).toBe(
        "new-access-token",
      );
    });

    it("refuses to force a renewal for a connection that needs to be reconnected", async () => {
      const realmId = await connect(50);
      await db()
        .update(quickbooksConnections)
        .set({ status: "needs_reconnect" })
        .where(eq(quickbooksConnections.realmId, realmId));
      const intuit = createFakeIntuit(() => tokenReply());

      await expect(forceRefresh(deps(intuit), realmId)).rejects.toBeInstanceOf(
        NeedsReconnectError,
      );
      expect(intuit.calls).toHaveLength(0);
    });
  });

  describe("when Intuit refuses the refresh token", () => {
    it("marks the connection as needs_reconnect and keeps the stored tokens", async () => {
      const realmId = await connect(1);
      const before = await row(realmId);
      const intuit = createFakeIntuit(() => errorReply("invalid_grant"));

      await expect(
        getAccessToken(realmId, deps(intuit)),
      ).rejects.toBeInstanceOf(NeedsReconnectError);

      const after = await row(realmId);
      expect(after.status).toBe("needs_reconnect");
      expect(after.accessTokenEncrypted).toBe(before.accessTokenEncrypted);
      expect(after.refreshTokenEncrypted).toBe(before.refreshTokenEncrypted);
    });

    it("does not use the stored tokens again and does not call Intuit again", async () => {
      const realmId = await connect(1);
      const intuit = createFakeIntuit(() => errorReply("invalid_grant"));
      await getAccessToken(realmId, deps(intuit)).catch(() => undefined);

      // Even if the access token looked fresh, a connection in this state is not used.
      await db()
        .update(quickbooksConnections)
        .set({ accessTokenExpiresAt: new Date(START.getTime() + 60 * MINUTE) })
        .where(eq(quickbooksConnections.realmId, realmId));

      await expect(
        getAccessToken(realmId, deps(intuit)),
      ).rejects.toBeInstanceOf(NeedsReconnectError);
      expect(intuit.calls).toHaveLength(1);
    });

    it("makes one call to Intuit when several renewals fail at the same time", async () => {
      const realmId = await connect(1);
      const intuit = createFakeIntuit(async () => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        return errorReply("invalid_grant");
      });

      const results = await Promise.allSettled(
        Array.from({ length: 4 }, () => getAccessToken(realmId, deps(intuit))),
      );

      expect(intuit.calls).toHaveLength(1);
      for (const result of results) {
        expect(result.status).toBe("rejected");
        expect((result as PromiseRejectedResult).reason).toBeInstanceOf(
          NeedsReconnectError,
        );
      }
    });

    it("lets the user connect again: the same company goes back to connected", async () => {
      const realmId = await connect(1);
      const intuit = createFakeIntuit(() => errorReply("invalid_grant"));
      await getAccessToken(realmId, deps(intuit)).catch(() => undefined);
      expect((await row(realmId)).status).toBe("needs_reconnect");

      current = new Date(START.getTime() + 5 * MINUTE);
      await saveConnection({ db: db(), config: CONFIG, now: clock }, realmId, {
        accessToken: "reconnected-access-token",
        refreshToken: "reconnected-refresh-token",
        accessTokenExpiresAt: new Date(current.getTime() + 60 * MINUTE),
        refreshTokenExpiresAt: new Date(
          current.getTime() + 100 * 24 * 60 * MINUTE,
        ),
        refreshTokenHardExpiresAt: null,
      });

      const saved = await row(realmId);
      expect(saved.status).toBe("connected");
      expect(saved.connectedAt).toEqual(current);
      expect(await getAccessToken(realmId, deps(intuit))).toBe(
        "reconnected-access-token",
      );
      const count = await db()
        .select({ n: sql<number>`count(*)::int` })
        .from(quickbooksConnections)
        .where(eq(quickbooksConnections.realmId, realmId));
      expect(count[0].n).toBe(1);
    });
  });

  describe("when the renewal cannot finish", () => {
    it.each([
      [
        "Intuit has a server problem",
        () => ({ status: 503, body: "busy" }),
        QuickBooksUnavailableError,
      ],
      [
        "Intuit refuses the client",
        () => errorReply("invalid_client", 401),
        TokenRequestError,
      ],
    ])(
      "leaves the row as it was when %s, and the next call tries again",
      async (_name, reply, errorType) => {
        const realmId = await connect(1);
        const before = await row(realmId);
        const intuit = createFakeIntuit(reply);

        await expect(
          getAccessToken(realmId, deps(intuit)),
        ).rejects.toBeInstanceOf(errorType);

        expect(await row(realmId)).toEqual(before);
        await expect(
          getAccessToken(realmId, deps(intuit)),
        ).rejects.toBeInstanceOf(errorType);
        expect(intuit.calls).toHaveLength(2);
        expect((await row(realmId)).status).toBe("connected");
      },
    );

    it("gives up after the timeout, leaves the row as it was and frees the lock", async () => {
      const realmId = await connect(1);
      const before = await row(realmId);
      const hanging = createFakeIntuit(() => new Promise<never>(() => {}));

      await expect(
        getAccessToken(realmId, deps(hanging, 50)),
      ).rejects.toBeInstanceOf(QuickBooksUnavailableError);
      expect(await row(realmId)).toEqual(before);

      // The lock is free: the next call renews without waiting.
      const working = createFakeIntuit(() =>
        tokenReply({ access_token: "new-access-token" }),
      );
      await expect(getAccessToken(realmId, deps(working))).resolves.toBe(
        "new-access-token",
      );
    });

    it("an InvalidGrantError is turned into needs_reconnect and never reaches the caller as it is", async () => {
      const realmId = await connect(1);
      const intuit = createFakeIntuit(() => errorReply("invalid_grant"));

      const error = await getAccessToken(realmId, deps(intuit)).catch(
        (e: unknown) => e,
      );

      expect(error).toBeInstanceOf(NeedsReconnectError);
      expect(error).not.toBeInstanceOf(InvalidGrantError);
    });
  });

  describe("what is logged or thrown", () => {
    it("never contains a token, the client secret or the key, whatever goes wrong", async () => {
      const realmId = await connect(1);
      const replies = [
        errorReply("invalid_grant"),
        errorReply("invalid_client", 401),
        { status: 503, body: "old-refresh-token old-access-token" },
        { status: 200, body: "not json old-refresh-token" },
      ];
      const sensitive = [
        "old-access-token",
        "old-refresh-token",
        CONFIG.clientSecret,
        CONFIG.clientId,
        KEY.toString("base64"),
      ];

      for (const reply of replies) {
        // Each round starts from a connection that works.
        await db()
          .update(quickbooksConnections)
          .set({ status: "connected" })
          .where(eq(quickbooksConnections.realmId, realmId));
        const intuit = createFakeIntuit(() => reply);
        const error = await getAccessToken(realmId, deps(intuit)).catch(
          (e: unknown) => e,
        );
        const text = `${(error as Error).name} ${(error as Error).message}`;

        for (const value of sensitive) expect(text).not.toContain(value);
      }
    });
  });
});
