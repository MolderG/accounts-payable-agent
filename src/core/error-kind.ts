// A short description of an error that is safe to log: its name and, when it has one, its code.
// The message is left out on purpose. A database or network error message can carry the
// connection URL, a query and its values.
//
//   describeError(error)  ->  "Error, ECONNREFUSED"   (database not running)
//                             "DrizzleQueryError, 28P01"   (Postgres error code on the cause)
//                             "TypeError"             (no code)

// Codes look like ECONNREFUSED or 57P01. Anything else is not a code, so it is dropped.
const CODE_PATTERN = /^[A-Z0-9_]{2,40}$/;

function codeOf(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || !("code" in value)) {
    return undefined;
  }
  const { code } = value;
  return typeof code === "string" && CODE_PATTERN.test(code) ? code : undefined;
}

export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return "unknown error";

  // Drizzle wraps the driver error. The Postgres or network code is on `cause`.
  const code = codeOf(error) ?? codeOf(error.cause);
  return code ? `${error.name}, ${code}` : error.name;
}
