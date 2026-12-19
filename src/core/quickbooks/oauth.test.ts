import { describe, expect, it } from "vitest";
import type { QuickBooksConfig } from "./config";
import {
  InvalidGrantError,
  QuickBooksUnavailableError,
  TokenRequestError,
} from "./errors";
import {
  AUTHORIZATION_URL,
  TOKEN_URL,
  buildAuthorizationUrl,
  exchangeCode,
  refreshTokens,
} from "./oauth";
import {
  createFakeIntuit,
  errorReply,
  tokenReply,
} from "./testing/fake-intuit";

// Placeholder values only. None of them is a real credential.
const CONFIG: QuickBooksConfig = {
  clientId: "test-client-id",
  clientSecret: "test-client-secret",
  redirectUri: "http://localhost:3000/api/quickbooks/callback",
  encryptionKey: Buffer.alloc(32, 7),
};
const NOW = new Date("2024-03-01T12:00:00.000Z");
const clock = () => NOW;

describe("buildAuthorizationUrl", () => {
  it("points to Intuit with the client, the scope, the redirect and the state", () => {
    const url = buildAuthorizationUrl(CONFIG, "state-123");

    expect(`${url.origin}${url.pathname}`).toBe(AUTHORIZATION_URL);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "test-client-id",
      response_type: "code",
      scope: "com.intuit.quickbooks.accounting",
      redirect_uri: "http://localhost:3000/api/quickbooks/callback",
      state: "state-123",
    });
  });

  it("never puts the client secret in the URL", () => {
    const url = buildAuthorizationUrl(CONFIG, "state-123");

    expect(url.href).not.toContain("test-client-secret");
  });
});

describe("exchangeCode", () => {
  it("posts the code to the token endpoint the way Intuit documents", async () => {
    const intuit = createFakeIntuit(() => tokenReply());

    await exchangeCode(CONFIG, "the-code", { fetch: intuit.fetch, now: clock });

    expect(intuit.calls).toHaveLength(1);
    const [call] = intuit.calls;
    expect(call.url).toBe(TOKEN_URL);
    expect(call.method).toBe("POST");
    expect(call.headers.get("authorization")).toBe(
      `Basic ${Buffer.from("test-client-id:test-client-secret").toString("base64")}`,
    );
    expect(call.headers.get("content-type")).toBe(
      "application/x-www-form-urlencoded",
    );
    expect(call.headers.get("accept")).toBe("application/json");
    expect(call.headers.get("x-include-refresh-token-hard-expires-in")).toBe(
      "true",
    );
    expect(Object.fromEntries(call.form)).toEqual({
      grant_type: "authorization_code",
      code: "the-code",
      redirect_uri: "http://localhost:3000/api/quickbooks/callback",
    });
  });

  it("does not follow a redirect and gives the call a timeout", async () => {
    const intuit = createFakeIntuit(() => tokenReply());

    await exchangeCode(CONFIG, "the-code", { fetch: intuit.fetch, now: clock });

    // A redirect must not carry the Authorization header to another host.
    expect(intuit.calls[0].init.redirect).toBe("error");
    expect(intuit.calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it("turns the answer into tokens and expiry times counted from the clock", async () => {
    const intuit = createFakeIntuit(() =>
      tokenReply({
        access_token: "a-token",
        refresh_token: "r-token",
        expires_in: 3600,
        x_refresh_token_expires_in: 8640000,
        x_refresh_token_hard_expires_in: 157680000,
      }),
    );

    const tokens = await exchangeCode(CONFIG, "the-code", {
      fetch: intuit.fetch,
      now: clock,
    });

    expect(tokens).toEqual({
      accessToken: "a-token",
      refreshToken: "r-token",
      accessTokenExpiresAt: new Date("2024-03-01T13:00:00.000Z"),
      refreshTokenExpiresAt: new Date(NOW.getTime() + 8640000 * 1000),
      refreshTokenHardExpiresAt: new Date(NOW.getTime() + 157680000 * 1000),
    });
  });

  it("leaves the hard expiry empty when Intuit does not send it", async () => {
    const intuit = createFakeIntuit(() =>
      tokenReply({ x_refresh_token_hard_expires_in: undefined }),
    );

    const tokens = await exchangeCode(CONFIG, "the-code", {
      fetch: intuit.fetch,
      now: clock,
    });

    expect(tokens.refreshTokenHardExpiresAt).toBeNull();
  });
});

describe("refreshTokens", () => {
  it("posts the refresh token and nothing else", async () => {
    const intuit = createFakeIntuit(() => tokenReply());

    await refreshTokens(CONFIG, "old-refresh-token", {
      fetch: intuit.fetch,
      now: clock,
    });

    const [call] = intuit.calls;
    expect(call.url).toBe(TOKEN_URL);
    expect(Object.fromEntries(call.form)).toEqual({
      grant_type: "refresh_token",
      refresh_token: "old-refresh-token",
    });
  });

  it("returns the refresh token Intuit sent, even when it looks unchanged", async () => {
    const intuit = createFakeIntuit(() =>
      tokenReply({ refresh_token: "same-refresh-token" }),
    );

    const tokens = await refreshTokens(CONFIG, "same-refresh-token", {
      fetch: intuit.fetch,
      now: clock,
    });

    expect(tokens.refreshToken).toBe("same-refresh-token");
  });
});

describe("a failed token request", () => {
  const deps = (intuit: ReturnType<typeof createFakeIntuit>) => ({
    fetch: intuit.fetch,
    now: clock,
  });

  it("is an InvalidGrantError when Intuit answers invalid_grant", async () => {
    const intuit = createFakeIntuit(() => errorReply("invalid_grant"));

    await expect(
      refreshTokens(CONFIG, "old", deps(intuit)),
    ).rejects.toBeInstanceOf(InvalidGrantError);
    await expect(
      exchangeCode(CONFIG, "used-code", deps(intuit)),
    ).rejects.toBeInstanceOf(InvalidGrantError);
  });

  it("is not an InvalidGrantError for another refusal, such as a wrong client secret", async () => {
    const intuit = createFakeIntuit(() => errorReply("invalid_client", 401));

    const error = await refreshTokens(CONFIG, "old", deps(intuit)).catch(
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(TokenRequestError);
    expect(error).not.toBeInstanceOf(InvalidGrantError);
    expect((error as TokenRequestError).status).toBe(401);
    expect((error as TokenRequestError).oauthError).toBe("invalid_client");
  });

  it.each([500, 502, 503, 429, 408])(
    "is a QuickBooksUnavailableError for HTTP %i",
    async (status) => {
      const intuit = createFakeIntuit(() => ({ status, body: "busy" }));

      await expect(
        refreshTokens(CONFIG, "old", deps(intuit)),
      ).rejects.toBeInstanceOf(QuickBooksUnavailableError);
    },
  );

  it("is a QuickBooksUnavailableError when the network fails", async () => {
    const failing = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;

    await expect(
      refreshTokens(CONFIG, "old", { fetch: failing, now: clock }),
    ).rejects.toBeInstanceOf(QuickBooksUnavailableError);
  });

  it("is a QuickBooksUnavailableError when Intuit does not answer in time", async () => {
    const intuit = createFakeIntuit(() => new Promise<never>(() => {}));

    await expect(
      refreshTokens(CONFIG, "old", { ...deps(intuit), timeoutMs: 20 }),
    ).rejects.toBeInstanceOf(QuickBooksUnavailableError);
  });

  it.each([
    ["a body that is not JSON", { status: 200, body: "<html>oops</html>" }],
    ["a missing refresh token", tokenReply({ refresh_token: undefined })],
    ["an empty access token", tokenReply({ access_token: "" })],
    ["an expiry that is not a number", tokenReply({ expires_in: "soon" })],
    ["a negative expiry", tokenReply({ expires_in: -5 })],
  ])("is a TokenRequestError for %s", async (_name, reply) => {
    const intuit = createFakeIntuit(() => reply);

    await expect(
      refreshTokens(CONFIG, "old", deps(intuit)),
    ).rejects.toBeInstanceOf(TokenRequestError);
  });

  it("never puts a token, the code, the client secret or Intuit's answer in the error", async () => {
    const secrets = [
      "secret-code-value",
      "secret-refresh-value",
      "secret-access-value",
      "secret-body-value",
    ];
    const replies = [
      { status: 400, body: { error: "invalid_grant", detail: secrets[3] } },
      { status: 401, body: { error: "invalid_client", detail: secrets[3] } },
      { status: 500, body: secrets[3] },
      { status: 200, body: `not json ${secrets[2]} ${secrets[3]}` },
      tokenReply({ access_token: secrets[2], refresh_token: undefined }),
    ];

    for (const reply of replies) {
      const intuit = createFakeIntuit(() => reply);
      const error = await exchangeCode(CONFIG, secrets[0], deps(intuit)).catch(
        (e: unknown) => e,
      );
      const text = `${(error as Error).name} ${(error as Error).message}`;

      expect(error).toBeInstanceOf(Error);
      for (const secret of [...secrets, CONFIG.clientSecret, CONFIG.clientId]) {
        expect(text).not.toContain(secret);
      }
      expect(text).not.toContain(
        Buffer.from("test-client-id:test-client-secret").toString("base64"),
      );
    }
  });
});
