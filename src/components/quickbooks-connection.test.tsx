import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createDb, type Database } from "../db/client";
import { quickbooksConnections } from "../db/schema";
import type { QuickBooksConfig } from "../core/quickbooks/config";
import {
  getConnection,
  saveConnection,
  summarize,
  type ConnectionView,
} from "../core/quickbooks/connection";
import { NeedsReconnectError } from "../core/quickbooks/errors";
import { NOTICE_CODES } from "../core/quickbooks/notice";
import {
  createFakeIntuit,
  errorReply,
} from "../core/quickbooks/testing/fake-intuit";
import { getAccessToken } from "../core/quickbooks/tokens";
import { QuickBooksConnection } from "./quickbooks-connection";

const AT = new Date("2024-03-01T12:00:00.000Z");
const render = (view: ConnectionView, notice?: (typeof NOTICE_CODES)[number]) =>
  renderToStaticMarkup(<QuickBooksConnection view={view} notice={notice} />);

const connected: ConnectionView = {
  state: "connected",
  realmId: "9341450000000001",
  connectedAt: AT,
  accessTokenExpiresAt: new Date("2024-03-01T13:00:00.000Z"),
};

// The link that starts the OAuth flow, as a real <a href> so it works without JavaScript.
const CONNECT_LINK = /<a[^>]*href="\/api\/quickbooks\/connect"[^>]*>/;

describe("QuickBooksConnection: the three states", () => {
  it("not connected: says so and offers Connect", () => {
    const html = render({ state: "not_connected" });

    expect(html).toContain("Not connected");
    expect(html).toMatch(CONNECT_LINK);
    expect(html).toContain("Connect to QuickBooks");
    expect(html).not.toContain("Reconnect");
  });

  it("connected: shows the company and the time, and always offers a way out", () => {
    const html = render(connected);

    expect(html).toContain("Connected");
    expect(html).toContain("9341450000000001");
    expect(html).toContain("2024-03-01 12:00 UTC");
    expect(html).toContain("2024-03-01 13:00 UTC");
    // A way out, for a key that changed or a refresh token that expired while the page still
    // says Connected: a secondary link to the same connect route.
    expect(html).toMatch(CONNECT_LINK);
    expect(html).toContain("Connect again");
    // It is the secondary action: Reconnect is only for a connection that stopped working.
    expect(html).not.toContain("Reconnect");
    // "Nothing to do" would be false: the link above is the way out.
    expect(html).not.toContain("Nothing to do");
  });

  it("needs reconnect: says why and offers Reconnect", () => {
    const html = render({ ...connected, state: "needs_reconnect" });

    expect(html).toContain("Needs reconnect");
    expect(html).toMatch(CONNECT_LINK);
    expect(html).toContain("Reconnect to QuickBooks");
  });

  it("unavailable: explains how to fix it and offers no button", () => {
    const html = render({ state: "unavailable" });

    expect(html).toContain("Could not read the connection status");
    expect(html).toContain("docker compose up -d");
    expect(html).not.toMatch(CONNECT_LINK);
  });
});

describe("QuickBooksConnection: messages from the callback", () => {
  it("shows nothing extra when there is no notice", () => {
    expect(render({ state: "not_connected" })).not.toContain('role="alert"');
  });

  it("explains a refusal and says nothing was saved", () => {
    const html = render({ state: "not_connected" }, "denied");

    expect(html).toContain("Connection cancelled");
    expect(html).toContain("nothing was saved");
  });

  it("shows a fixed message for every notice code", () => {
    const seen = new Set<string>();

    for (const code of NOTICE_CODES) {
      // The "connected" notice only shows over a connection that is connected.
      const view =
        code === "connected" ? connected : { state: "not_connected" as const };
      const html = render(view, code);
      const title = /data-slot="alert-title"[^>]*>([^<]+)</.exec(html)?.[1];

      expect(title, `no message for ${code}`).toBeTruthy();
      seen.add(title ?? "");
    }

    // Every code has its own message.
    expect(seen.size).toBe(NOTICE_CODES.length);
  });

  describe("the connected notice", () => {
    // The URL can be old: a bookmark, a reloaded tab, or a made-up link. The notice only tells
    // the truth when the database says the connection is connected.
    it("shows when the connection is connected", () => {
      expect(render(connected, "connected")).toContain("QuickBooks connected");
    });

    it("does not show over an empty table", () => {
      const html = render({ state: "not_connected" }, "connected");

      expect(html).not.toContain("The connection was saved");
      expect(html).not.toContain('data-slot="alert"');
      expect(html).toContain("Not connected");
    });

    it("does not show over a connection that needs a reconnect", () => {
      const html = render(
        { ...connected, state: "needs_reconnect" },
        "connected",
      );

      expect(html).not.toContain("The connection was saved");
      expect(html).toContain("Needs reconnect");
    });

    it("does not show when the database is unavailable", () => {
      const html = render({ state: "unavailable" }, "connected");

      expect(html).not.toContain("The connection was saved");
    });
  });

  it("tells the user to start again when the state could not be verified", () => {
    const html = render({ state: "not_connected" }, "invalid_state");

    expect(html).toContain("could not be verified");
    expect(html).toContain("Nothing was saved");
  });
});

describe("a connection that Intuit stopped accepting", () => {
  // invalid_grant on a renewal -> needs_reconnect in the database -> Reconnect on the page.
  // Real Postgres (migrations applied), fake Intuit, a `test-…` company id and a clock in the past.
  let database: Database | undefined;
  const realmId = `test-${randomUUID()}`;
  const config: QuickBooksConfig = {
    clientId: "test-client-id",
    clientSecret: "test-client-secret",
    redirectUri: "http://localhost:3000/api/quickbooks/callback",
    encryptionKey: Buffer.alloc(32, 9),
  };

  beforeAll(() => {
    database = createDb();
  });

  afterAll(async () => {
    if (database) {
      await database.db
        .delete(quickbooksConnections)
        .where(eq(quickbooksConnections.realmId, realmId));
    }
    await database?.close();
  });

  it("shows Reconnect instead of Connected", async () => {
    if (!database) throw new Error("the database client was not created");
    const { db } = database;
    const now = () => AT;
    await saveConnection({ db, config, now }, realmId, {
      accessToken: "old-access-token",
      refreshToken: "old-refresh-token",
      accessTokenExpiresAt: new Date(AT.getTime() + 60_000),
      refreshTokenExpiresAt: new Date(AT.getTime() + 86_400_000),
      refreshTokenHardExpiresAt: null,
    });
    const before = render(summarize(await getConnection(db, realmId)));
    expect(before).toContain("Connected");
    expect(before).not.toContain("Reconnect");

    const intuit = createFakeIntuit(() => errorReply("invalid_grant"));
    await expect(
      getAccessToken(realmId, { db, config, fetch: intuit.fetch, now }),
    ).rejects.toBeInstanceOf(NeedsReconnectError);

    const after = render(summarize(await getConnection(db, realmId)));
    expect(after).toContain("Needs reconnect");
    expect(after).toContain("Reconnect to QuickBooks");
    expect(after).toMatch(CONNECT_LINK);
  });
});
