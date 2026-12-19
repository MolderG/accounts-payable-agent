import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { createDb, type Database } from "../../db/client";
import { quickbooksConnections } from "../../db/schema";
import type { QuickBooksConfig } from "./config";
import { STATE_COOKIE } from "./state";
import { getAccessToken } from "./tokens";
import {
  createCallbackHandler,
  createConnectHandler,
  type CallbackDeps,
} from "./handlers";
import {
  createFakeIntuit,
  errorReply,
  tokenReply,
} from "./testing/fake-intuit";
import { AUTHORIZATION_URL } from "./oauth";

// The callback tests use the real Postgres (migrations applied) and a fake Intuit. They only
// create and delete rows with their own `test-…` company ids. The fixed clock is in the past,
// so a leftover test row never looks newer than a real connection.

// Placeholder values only. None of them is a real credential.
const CONFIG: QuickBooksConfig = {
  clientId: "test-client-id",
  clientSecret: "test-client-secret",
  redirectUri: "http://localhost:3000/api/quickbooks/callback",
  encryptionKey: Buffer.alloc(32, 9),
};
const HTTPS_CONFIG: QuickBooksConfig = {
  ...CONFIG,
  redirectUri: "https://example.test/api/quickbooks/callback",
};
const NOW = new Date("2024-03-01T12:00:00.000Z");
const STATE = "s".repeat(43);

const cookieLines = (response: Response) => response.headers.getSetCookie();

describe("GET /api/quickbooks/connect", () => {
  const connect = (config: QuickBooksConfig = CONFIG, logs: string[] = []) =>
    createConnectHandler({
      getConfig: () => config,
      log: (message) => logs.push(message),
    });

  it("redirects to Intuit with the client, the scope, the redirect and a state", async () => {
    const response = await connect()();

    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location") ?? "");
    expect(`${location.origin}${location.pathname}`).toBe(AUTHORIZATION_URL);
    expect(location.searchParams.get("client_id")).toBe("test-client-id");
    expect(location.searchParams.get("response_type")).toBe("code");
    expect(location.searchParams.get("scope")).toBe(
      "com.intuit.quickbooks.accounting",
    );
    expect(location.searchParams.get("redirect_uri")).toBe(CONFIG.redirectUri);
    expect(location.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("saves the same state in a cookie that JavaScript cannot read and only this path receives", async () => {
    const response = await connect()();

    const [cookie] = cookieLines(response);
    const state = new URL(
      response.headers.get("location") ?? "",
    ).searchParams.get("state");
    expect(cookie).toContain(`${STATE_COOKIE}=${state};`);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/api/quickbooks");
    expect(cookie).toContain("Max-Age=600");
    // The redirect URI is http, so the cookie cannot be Secure or the browser would drop it.
    expect(cookie).not.toContain("Secure");
  });

  it("marks the cookie Secure when the redirect URI is https", async () => {
    const response = await connect(HTTPS_CONFIG)();

    expect(cookieLines(response)[0]).toContain("Secure");
  });

  it("uses a new state every time", async () => {
    const states = new Set<string | null>();
    for (let i = 0; i < 20; i++) {
      const response = await connect()();
      states.add(
        new URL(response.headers.get("location") ?? "").searchParams.get(
          "state",
        ),
      );
    }

    expect(states.size).toBe(20);
  });

  it("is never cached and never shows the client secret", async () => {
    const response = await connect()();

    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(JSON.stringify([...response.headers])).not.toContain(
      "test-client-secret",
    );
  });

  it("sends the user back to the home page when the QuickBooks variables are missing", async () => {
    const logs: string[] = [];
    const handler = createConnectHandler({
      getConfig: () => {
        throw new Error(
          "Invalid environment: QUICKBOOKS_CLIENT_ID missing or invalid.",
        );
      },
      log: (message) => logs.push(message),
    });

    const response = await handler();

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "/?quickbooks=not_configured",
    );
    expect(cookieLines(response)).toHaveLength(0);
    expect(logs.join(" ")).toContain("QUICKBOOKS_CLIENT_ID");
  });
});

describe("GET /api/quickbooks/callback", () => {
  let database: Database | undefined;
  const realms: string[] = [];
  let logs: string[] = [];

  const db = () => {
    if (!database) throw new Error("the database client was not created");
    return database.db;
  };

  beforeAll(() => {
    database = createDb();
  });

  afterEach(async () => {
    if (realms.length > 0) {
      await db()
        .delete(quickbooksConnections)
        .where(inArray(quickbooksConnections.realmId, realms));
    }
    realms.length = 0;
    logs = [];
  });

  afterAll(async () => {
    await database?.close();
  });

  function setup(
    reply: Parameters<typeof createFakeIntuit>[0] = () => tokenReply(),
    overrides: Partial<CallbackDeps> = {},
  ) {
    const intuit = createFakeIntuit(reply);
    const handler = createCallbackHandler({
      getConfig: () => CONFIG,
      getDb: () => db(),
      fetch: intuit.fetch,
      now: () => NOW,
      log: (message) => logs.push(message),
      ...overrides,
    });
    return { intuit, handler };
  }

  /** A callback request. `cookie` and the query default to a correct one. */
  function callback(
    query: Record<string, string | undefined> = {},
    cookie: string | null = `${STATE_COOKIE}=${STATE}`,
  ) {
    const realmId = `test-${randomUUID()}`;
    realms.push(realmId);
    const params = new URLSearchParams();
    const all = { code: "the-code", realmId, state: STATE, ...query };
    for (const [key, value] of Object.entries(all)) {
      if (value !== undefined) params.set(key, value);
    }
    return {
      realmId: all.realmId ?? realmId,
      request: new Request(
        `http://localhost:3000/api/quickbooks/callback?${params}`,
        { headers: cookie ? { cookie } : {} },
      ),
    };
  }

  const savedRows = async (realmId: string) =>
    db()
      .select()
      .from(quickbooksConnections)
      .where(eq(quickbooksConnections.realmId, realmId));

  const clearsTheCookie = (response: Response) => {
    const [cookie] = cookieLines(response);
    expect(cookie).toContain(`${STATE_COOKIE}=;`);
    expect(cookie).toContain("Max-Age=0");
    expect(cookie).toContain("Path=/api/quickbooks");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
  };

  describe("when everything is right", () => {
    it("trades the code, saves the tokens encrypted and shows Connected", async () => {
      const { intuit, handler } = setup(() =>
        tokenReply({
          access_token: "new-access-token",
          refresh_token: "new-refresh-token",
        }),
      );
      const { realmId, request } = callback();

      const response = await handler(request);

      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe("/?quickbooks=connected");
      expect(intuit.calls).toHaveLength(1);
      expect(intuit.calls[0].form.get("grant_type")).toBe("authorization_code");
      expect(intuit.calls[0].form.get("code")).toBe("the-code");
      const rows = await savedRows(realmId);
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("connected");
      expect(rows[0].connectedAt).toEqual(NOW);
      expect(JSON.stringify(rows[0])).not.toContain("new-access-token");
      expect(JSON.stringify(rows[0])).not.toContain("new-refresh-token");
      // The saved tokens can be read back with the key.
      await expect(
        getAccessToken(realmId, {
          db: db(),
          config: CONFIG,
          fetch: intuit.fetch,
          now: () => NOW,
        }),
      ).resolves.toBe("new-access-token");
    });

    it("always clears the state cookie", async () => {
      const { handler } = setup();

      clearsTheCookie(await handler(callback().request));
    });

    it("clears a Secure cookie with the Secure attribute, so the browser accepts it", async () => {
      const { handler } = setup(() => tokenReply(), {
        getConfig: () => HTTPS_CONFIG,
      });

      const response = await handler(callback().request);

      expect(cookieLines(response)[0]).toContain("Secure");
    });

    it("is never cached", async () => {
      const { handler } = setup();

      const response = await handler(callback().request);

      expect(response.headers.get("cache-control")).toBe("no-store");
    });
  });

  describe("when the state is wrong, missing or already used", () => {
    // None of these may call Intuit or save anything.
    const cases: Array<
      [string, Record<string, string | undefined>, string | null]
    > = [
      [
        "a different state",
        { state: "x".repeat(43) },
        `${STATE_COOKIE}=${STATE}`,
      ],
      [
        "a state of another length",
        { state: "short" },
        `${STATE_COOKIE}=${STATE}`,
      ],
      ["no state in the URL", { state: undefined }, `${STATE_COOKIE}=${STATE}`],
      ["an empty state in the URL", { state: "" }, `${STATE_COOKIE}=${STATE}`],
      ["no cookie", {}, null],
      ["an empty cookie", {}, `${STATE_COOKIE}=`],
      ["another cookie only", {}, "other=1"],
    ];

    it.each(cases)(
      "refuses %s without calling Intuit or saving",
      async (_name, query, cookie) => {
        const { intuit, handler } = setup();
        const { realmId, request } = callback(query, cookie);

        const response = await handler(request);

        expect(response.headers.get("location")).toBe(
          "/?quickbooks=invalid_state",
        );
        expect(intuit.calls).toHaveLength(0);
        expect(await savedRows(realmId)).toHaveLength(0);
        clearsTheCookie(response);
      },
    );

    it("refuses the same callback a second time, because the first one cleared the cookie", async () => {
      const { intuit, handler } = setup();
      const first = callback();
      const firstResponse = await handler(first.request);
      expect(firstResponse.headers.get("location")).toBe(
        "/?quickbooks=connected",
      );
      clearsTheCookie(firstResponse);

      // Reloading the page: the browser no longer has the cookie, but the URL is the same.
      const replay = new Request(first.request.url);
      const replayResponse = await handler(replay);

      expect(replayResponse.headers.get("location")).toBe(
        "/?quickbooks=invalid_state",
      );
      expect(intuit.calls).toHaveLength(1);
      expect(await savedRows(first.realmId)).toHaveLength(1);
    });
  });

  describe("when the user refuses on the Intuit page", () => {
    it("shows the refusal and saves nothing", async () => {
      const { intuit, handler } = setup();
      const { realmId, request } = callback({
        error: "access_denied",
        code: undefined,
      });

      const response = await handler(request);

      expect(response.headers.get("location")).toBe("/?quickbooks=denied");
      expect(intuit.calls).toHaveLength(0);
      expect(await savedRows(realmId)).toHaveLength(0);
      clearsTheCookie(response);
    });

    it("shows the refusal even if Intuit leaves the state out of an error answer", async () => {
      const { intuit, handler } = setup();
      const { realmId, request } = callback(
        { error: "access_denied", code: undefined, state: undefined },
        null,
      );

      const response = await handler(request);

      expect(response.headers.get("location")).toBe("/?quickbooks=denied");
      expect(intuit.calls).toHaveLength(0);
      expect(await savedRows(realmId)).toHaveLength(0);
    });

    it("shows a different message for any other error and never repeats the text from the URL", async () => {
      const { intuit, handler } = setup();
      const { request } = callback({ error: "invalid_scope", code: undefined });
      const other = callback({
        error: "<script>alert(1)</script>",
        code: undefined,
      });

      const response = await handler(request);
      const otherResponse = await handler(other.request);

      expect(response.headers.get("location")).toBe(
        "/?quickbooks=provider_error",
      );
      expect(otherResponse.headers.get("location")).toBe(
        "/?quickbooks=provider_error",
      );
      expect(intuit.calls).toHaveLength(0);
    });
  });

  describe("when the answer is incomplete", () => {
    it.each([
      ["no code", { code: undefined }],
      ["an empty code", { code: "" }],
      ["no company id", { realmId: "" }],
      ["a company id with strange characters", { realmId: "../../etc; drop" }],
    ])("refuses %s without calling Intuit", async (_name, query) => {
      const { intuit, handler } = setup();
      const { request } = callback(query);

      const response = await handler(request);

      expect(response.headers.get("location")).toBe(
        "/?quickbooks=invalid_request",
      );
      expect(intuit.calls).toHaveLength(0);
    });
  });

  describe("when the exchange fails", () => {
    it.each([
      [
        "Intuit refuses the code (invalid_grant)",
        () => errorReply("invalid_grant"),
        "exchange_failed",
      ],
      [
        "Intuit has a server problem",
        () => ({ status: 503, body: "busy" }),
        "unavailable",
      ],
      [
        "Intuit refuses the client",
        () => errorReply("invalid_client", 401),
        "provider_error",
      ],
    ])(
      "when %s, saves nothing and says what happened",
      async (_name, reply, notice) => {
        const { handler } = setup(reply);
        const { realmId, request } = callback();

        const response = await handler(request);

        expect(response.headers.get("location")).toBe(`/?quickbooks=${notice}`);
        expect(await savedRows(realmId)).toHaveLength(0);
        clearsTheCookie(response);
      },
    );

    it("says the save failed when the database is not available", async () => {
      const broken = createDb();
      await broken.close();
      const { handler } = setup(() => tokenReply(), { getDb: () => broken.db });
      const { request } = callback();

      const response = await handler(request);

      expect(response.headers.get("location")).toBe(
        "/?quickbooks=internal_error",
      );
      clearsTheCookie(response);
    });

    it("sends the user to the home page when the QuickBooks variables are missing", async () => {
      const { intuit, handler } = setup(() => tokenReply(), {
        getConfig: () => {
          throw new Error(
            "Invalid environment: TOKEN_ENCRYPTION_KEY missing or invalid.",
          );
        },
      });

      const response = await handler(callback().request);

      expect(response.headers.get("location")).toBe(
        "/?quickbooks=not_configured",
      );
      expect(intuit.calls).toHaveLength(0);
      clearsTheCookie(response);
    });
  });

  describe("what leaves the app", () => {
    it("never shows a token, the code, the client secret, the key or the company id in a log, a redirect or a response", async () => {
      const sentinels = {
        code: "sentinel-authorization-code",
        access: "sentinel-access-token",
        refresh: "sentinel-refresh-token",
        body: "sentinel-intuit-body",
      };
      const replies: Array<
        () => ReturnType<Parameters<typeof createFakeIntuit>[0]>
      > = [
        () =>
          tokenReply({
            access_token: sentinels.access,
            refresh_token: sentinels.refresh,
          }),
        () => ({
          status: 400,
          body: { error: "invalid_grant", detail: sentinels.body },
        }),
        () => ({
          status: 401,
          body: { error: "invalid_client", detail: sentinels.body },
        }),
        () => ({ status: 503, body: sentinels.body }),
        () => ({
          status: 200,
          body: `not json ${sentinels.access} ${sentinels.body}`,
        }),
      ];

      for (const reply of replies) {
        logs = [];
        const { handler } = setup(reply);
        const { realmId, request } = callback({ code: sentinels.code });
        const response = await handler(request);

        const everything = [
          ...logs,
          response.headers.get("location"),
          ...cookieLines(response),
          JSON.stringify([...response.headers]),
          await response.text(),
        ].join("\n");
        for (const secret of [
          ...Object.values(sentinels),
          CONFIG.clientSecret,
          CONFIG.clientId,
          CONFIG.encryptionKey.toString("base64"),
          realmId,
        ]) {
          expect(everything).not.toContain(secret);
        }
      }
    });

    it("keeps the database error out of the log", async () => {
      const broken = createDb();
      await broken.close();
      const { handler } = setup(() => tokenReply(), { getDb: () => broken.db });

      await handler(callback().request);

      const text = logs.join("\n");
      expect(text).not.toContain("test-client-secret");
      expect(text).not.toContain("v1.");
      expect(text).not.toMatch(/insert into/i);
    });
  });
});
