import type { Db } from "../../db/client";
import { describeError } from "../error-kind";
import type { QuickBooksConfig } from "./config";
import { saveConnection } from "./connection";
import { InvalidGrantError, QuickBooksUnavailableError } from "./errors";
import { noticeLocation, type NoticeCode } from "./notice";
import { buildAuthorizationUrl, exchangeCode } from "./oauth";
import { createState, STATE_COOKIE, statesMatch } from "./state";

// The two OAuth routes, written with the standard Request and Response so they have no Next.js
// in them. `src/app/api/quickbooks/*/route.ts` only plugs the real config, database, fetch and
// clock into them. Tests plug in a fake Intuit instead.
//
// Nothing here ever puts a token, the authorization code, the client secret or a company id in
// a redirect, a log line or a response. The user is sent back to the home page with a short
// notice code (see notice.ts), and the page shows a fixed message for it.

const STATE_COOKIE_PATH = "/api/quickbooks";
const STATE_COOKIE_MAX_AGE_SECONDS = 600; // 10 minutes to sign in on Intuit's page

// Intuit's company ids are numbers, but only a safe shape is required here, because the id is
// stored and used as a key. Anything else is refused before Intuit is called.
const REALM_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

type Log = (message: string) => void;
const defaultLog: Log = (message) => console.error(message);

function cookie(value: string, options: { secure: boolean; remove?: boolean }) {
  const parts = [
    `${STATE_COOKIE}=${value}`,
    `Path=${STATE_COOKIE_PATH}`,
    `Max-Age=${options.remove ? 0 : STATE_COOKIE_MAX_AGE_SECONDS}`,
    "HttpOnly",
    "SameSite=Lax",
  ];
  // An old browser ignores Max-Age=0 but understands a date in the past.
  if (options.remove) parts.push("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  // A Secure cookie can only be replaced or removed by a response that is Secure too.
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}

const isSecure = (config: QuickBooksConfig) =>
  config.redirectUri.startsWith("https:");

function redirect(status: 302 | 303, location: string, setCookie?: string) {
  const headers = new Headers({
    Location: location,
    "Cache-Control": "no-store",
  });
  if (setCookie) headers.append("Set-Cookie", setCookie);
  return new Response(null, { status, headers });
}

function readCookie(header: string | null, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

export type ConnectDeps = {
  getConfig: () => QuickBooksConfig;
  log?: Log;
};

/** GET /api/quickbooks/connect: starts the OAuth flow. */
export function createConnectHandler({
  getConfig,
  log = defaultLog,
}: ConnectDeps) {
  return async function connect(): Promise<Response> {
    let config: QuickBooksConfig;
    try {
      config = getConfig();
    } catch (error) {
      // The message names the missing variables and never their values.
      log(`[quickbooks] ${(error as Error).message}`);
      return redirect(303, noticeLocation("not_configured"));
    }

    // A fresh random state for every attempt. It goes to Intuit in the URL and stays here in a
    // cookie, so the callback can tell that the user who comes back is the one who left.
    const state = createState();
    return redirect(
      302,
      buildAuthorizationUrl(config, state).href,
      cookie(state, { secure: isSecure(config) }),
    );
  };
}

export type CallbackDeps = {
  getConfig: () => QuickBooksConfig;
  getDb: () => Db;
  fetch: typeof fetch;
  now: () => Date;
  log?: Log;
};

/** GET /api/quickbooks/callback: Intuit sends the user back here. */
export function createCallbackHandler({
  getConfig,
  getDb,
  fetch,
  now,
  log = defaultLog,
}: CallbackDeps) {
  return async function callback(request: Request): Promise<Response> {
    let config: QuickBooksConfig | undefined;
    try {
      config = getConfig();
    } catch (error) {
      log(`[quickbooks] ${(error as Error).message}`);
    }

    // The state cookie is single use: it is removed on every answer, whatever the outcome. A
    // repeated or reloaded callback then arrives without it and is refused below.
    const removeCookie = cookie("", {
      secure: config ? isSecure(config) : false,
      remove: true,
    });
    const answer = (code: NoticeCode) =>
      redirect(303, noticeLocation(code), removeCookie);

    const params = new URL(request.url).searchParams;

    // An error from Intuit (the user said no, or the permission is not valid) only shows a
    // message. It saves nothing and calls nothing, so it needs no state check. Intuit may or
    // may not send the state back with an error.
    if (params.has("error")) {
      return answer(
        params.get("error") === "access_denied" ? "denied" : "provider_error",
      );
    }

    if (!config) return answer("not_configured");

    // From here on the state decides. A wrong, missing or reused state stops everything before
    // Intuit is called: this is what stops someone else's authorization from being attached to
    // this app (login CSRF).
    const savedState = readCookie(request.headers.get("cookie"), STATE_COOKIE);
    if (!statesMatch(savedState, params.get("state"))) {
      return answer("invalid_state");
    }

    const code = params.get("code");
    const realmId = params.get("realmId");
    if (!code || !realmId || !REALM_ID_PATTERN.test(realmId)) {
      return answer("invalid_request");
    }

    let tokens;
    try {
      tokens = await exchangeCode(config, code, { fetch, now });
    } catch (error) {
      // The messages of these errors are fixed text, so they are safe to log.
      log(`[quickbooks] ${(error as Error).name}: ${(error as Error).message}`);
      if (error instanceof InvalidGrantError) return answer("exchange_failed");
      if (error instanceof QuickBooksUnavailableError)
        return answer("unavailable");
      return answer("provider_error");
    }

    try {
      await saveConnection({ db: getDb(), config, now }, realmId, tokens);
    } catch (error) {
      // Only the kind of error (name and code). A database error message can carry the failed
      // query and its values.
      log(
        `[quickbooks] Could not save the connection (${describeError(error)}).`,
      );
      return answer("internal_error");
    }

    return answer("connected");
  };
}
