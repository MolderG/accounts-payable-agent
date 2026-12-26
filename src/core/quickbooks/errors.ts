// Errors of the QuickBooks connection. Every message is built from fixed text, status codes and
// OAuth error codes only. None of them carries a token, an authorization code, the client
// secret or the body of an Intuit answer, so any of them is safe to log.

export class QuickBooksError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/**
 * Intuit refused the code or the refresh token (`invalid_grant`): it is expired, already used
 * or revoked. The connection cannot recover on its own. The user must connect again.
 */
export class InvalidGrantError extends QuickBooksError {
  constructor() {
    super("Intuit refused the code or the refresh token (invalid_grant).");
  }
}

/** Intuit refused the request for another reason, or answered with something unexpected. */
export class TokenRequestError extends QuickBooksError {
  readonly status: number;
  readonly oauthError: string | undefined;

  constructor(message: string, status: number, oauthError?: string) {
    super(message);
    this.status = status;
    this.oauthError = oauthError;
  }
}

/** The network failed, Intuit did not answer in time, or Intuit had a server problem. Try again later. */
export class QuickBooksUnavailableError extends QuickBooksError {}

/**
 * Intuit refused an API request (a 4xx other than 408 and 429, for example 401 when the access
 * token is not accepted). Only the status and the Fault `code` and `type`, which are checked
 * against a strict pattern, are kept. The Fault message and the body never are.
 */
export class QuickBooksApiError extends QuickBooksError {
  readonly status: number;
  readonly faultCode: string | undefined;
  readonly faultType: string | undefined;

  constructor(
    message: string,
    status: number,
    fault: { code?: string; type?: string } = {},
  ) {
    super(message);
    this.status = status;
    this.faultCode = fault.code;
    this.faultType = fault.type;
  }
}

/** Intuit answered 200, but not in the shape the app expects. The message is fixed text. */
export class QuickBooksResponseError extends QuickBooksError {}

/** There is no saved connection for this company. */
export class NotConnectedError extends QuickBooksError {
  constructor() {
    super("QuickBooks is not connected. Connect it from the home page.");
  }
}

/** The saved connection stopped working. The user must connect again. */
export class NeedsReconnectError extends QuickBooksError {
  constructor() {
    super("The QuickBooks connection needs to be reconnected.");
  }
}
