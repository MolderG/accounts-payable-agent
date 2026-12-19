import { describeError } from "../error-kind";
import { EnvError } from "../env";
import { TokenCryptoError } from "./crypto";
import {
  NeedsReconnectError,
  NotConnectedError,
  QuickBooksError,
} from "./errors";
import type { ConnectionTimes } from "./tokens";

// What `pnpm quickbooks:refresh` prints. It lives here, away from the script, so it can be tested.
// Nothing in it can hold a token, the client secret or the key: it prints times and fixed text.

/** The lines for one set of times. */
export function formatTimes(label: string, times: ConnectionTimes): string[] {
  return [
    label,
    `  access token expires:  ${times.accessTokenExpiresAt.toISOString()}`,
    `  refresh token expires: ${times.refreshTokenExpiresAt.toISOString()}`,
    `  5-year limit:          ${times.refreshTokenHardExpiresAt?.toISOString() ?? "not sent by Intuit"}`,
    `  last saved:            ${times.updatedAt.toISOString()}`,
  ];
}

// Network error codes that mean "nobody is answering at that address".
const DATABASE_UNREACHABLE =
  /ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN/;

/** One sentence that says what went wrong and what to do next. */
export function describeRefreshError(error: unknown): string {
  if (error instanceof NotConnectedError) {
    return "No QuickBooks connection is saved. Start the app (pnpm dev), open http://localhost:3000 and select Connect.";
  }
  if (error instanceof NeedsReconnectError) {
    return "Intuit no longer accepts the saved connection. Open http://localhost:3000 and select Reconnect.";
  }
  if (error instanceof TokenCryptoError) {
    // The tokens were saved with another key, or the stored value was changed. The fix is the
    // same in both cases, and it is not in the database.
    return "TOKEN_ENCRYPTION_KEY does not match the saved tokens. Connect again from the home page.";
  }
  // The messages of these errors are fixed text: no token, no code, no secret.
  if (error instanceof QuickBooksError || error instanceof EnvError) {
    return error.message;
  }

  // Anything else: the name and the code only. The message of a database error can carry the
  // host, the user, the password or the query.
  const kind = describeError(error);
  const hint = DATABASE_UNREACHABLE.test(kind)
    ? " Is the database running (docker compose up -d)?"
    : "";
  return `Unexpected error (${kind}).${hint}`;
}
