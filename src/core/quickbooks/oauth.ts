import { z } from "zod";
import type { QuickBooksConfig } from "./config";
import {
  InvalidGrantError,
  QuickBooksUnavailableError,
  TokenRequestError,
} from "./errors";

// The two Intuit addresses and the one permission this app asks for (ADR-0004, Intuit's
// "Set up OAuth 2.0" page). No Intuit SDK: this file is the whole OAuth conversation.
export const AUTHORIZATION_URL = "https://appcenter.intuit.com/connect/oauth2";
export const TOKEN_URL =
  "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
export const SCOPE = "com.intuit.quickbooks.accounting";

const DEFAULT_TIMEOUT_MS = 10_000;

/** What the code under test or the app passes in: the network and the clock. */
export type TokenRequestDeps = {
  fetch: typeof fetch;
  now: () => Date;
  /** How long to wait for Intuit before giving up. */
  timeoutMs?: number;
};

export type TokenSet = {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: Date;
  refreshTokenExpiresAt: Date;
  /** The 5-year limit. Empty when Intuit does not send it. */
  refreshTokenHardExpiresAt: Date | null;
};

/** The URL that sends the user to Intuit's sign-in page. `state` guards the way back. */
export function buildAuthorizationUrl(
  config: QuickBooksConfig,
  state: string,
): URL {
  const url = new URL(AUTHORIZATION_URL);
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", SCOPE);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("state", state);
  return url;
}

/** Trades the one-time code from the callback for the first pair of tokens. */
export function exchangeCode(
  config: QuickBooksConfig,
  code: string,
  deps: TokenRequestDeps,
): Promise<TokenSet> {
  return requestTokens(
    config,
    {
      grant_type: "authorization_code",
      code,
      redirect_uri: config.redirectUri,
    },
    deps,
  );
}

/**
 * Trades a refresh token for a new access token. Intuit also sends a refresh token, which
 * may be a new value. The caller must save the one that comes back.
 */
export function refreshTokens(
  config: QuickBooksConfig,
  refreshToken: string,
  deps: TokenRequestDeps,
): Promise<TokenSet> {
  return requestTokens(
    config,
    { grant_type: "refresh_token", refresh_token: refreshToken },
    deps,
  );
}

const positiveSeconds = z.number().int().positive();

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  token_type: z.string(),
  expires_in: positiveSeconds,
  x_refresh_token_expires_in: positiveSeconds,
  // Sent only because the request asks for it (x-include-refresh-token-hard-expires-in).
  x_refresh_token_hard_expires_in: positiveSeconds.optional(),
});

// The OAuth error code, for example `invalid_grant`. Anything that does not look like one is
// dropped, so a strange answer can never end up in an error message.
function readOauthError(text: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    const code =
      typeof parsed === "object" && parsed !== null && "error" in parsed
        ? parsed.error
        : undefined;
    return typeof code === "string" && /^[a-z_]{1,40}$/.test(code)
      ? code
      : undefined;
  } catch {
    return undefined;
  }
}

async function requestTokens(
  config: QuickBooksConfig,
  form: Record<string, string>,
  deps: TokenRequestDeps,
): Promise<TokenSet> {
  // Times are counted from before the call, so a slow answer can only make them earlier.
  const requestedAt = deps.now();

  let response: Response;
  let text: string;
  try {
    response = await deps.fetch(TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "x-include-refresh-token-hard-expires-in": "true",
      },
      body: new URLSearchParams(form).toString(),
      // Never follow a redirect: it would carry the Authorization header to another host.
      redirect: "error",
      signal: AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    text = await response.text();
  } catch (error) {
    // Only the kind of failure is kept (for example TimeoutError), not its message.
    const kind = error instanceof Error ? error.name : "unknown error";
    throw new QuickBooksUnavailableError(`Could not reach Intuit (${kind}).`);
  }

  if (
    response.status >= 500 ||
    response.status === 408 ||
    response.status === 429
  ) {
    throw new QuickBooksUnavailableError(
      `Intuit is not available right now (HTTP ${response.status}).`,
    );
  }

  if (!response.ok) {
    const oauthError = readOauthError(text);
    if (oauthError === "invalid_grant") throw new InvalidGrantError();
    throw new TokenRequestError(
      `Intuit refused the token request (HTTP ${response.status}${oauthError ? `, ${oauthError}` : ""}).`,
      response.status,
      oauthError,
    );
  }

  let parsed: z.infer<typeof tokenResponseSchema>;
  try {
    parsed = tokenResponseSchema.parse(JSON.parse(text));
  } catch {
    throw new TokenRequestError(
      "Intuit sent a token answer in an unexpected format.",
      response.status,
    );
  }

  const after = (seconds: number) =>
    new Date(requestedAt.getTime() + seconds * 1000);

  return {
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token,
    accessTokenExpiresAt: after(parsed.expires_in),
    refreshTokenExpiresAt: after(parsed.x_refresh_token_expires_in),
    refreshTokenHardExpiresAt:
      parsed.x_refresh_token_hard_expires_in === undefined
        ? null
        : after(parsed.x_refresh_token_hard_expires_in),
  };
}
