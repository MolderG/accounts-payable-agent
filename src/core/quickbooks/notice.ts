// What the callback tells the home page. The page is reached with `/?quickbooks=<code>`, and
// the code comes from this closed list. The page shows a fixed message for each code and never
// shows text taken from the URL. No token, code or company id travels in the URL.
export const NOTICE_CODES = [
  "connected",
  "denied",
  "provider_error",
  "invalid_state",
  "invalid_request",
  "exchange_failed",
  "unavailable",
  "not_configured",
  "internal_error",
] as const;

export type NoticeCode = (typeof NOTICE_CODES)[number];

export const NOTICE_PARAM = "quickbooks";

/** Where to send the browser so the home page shows this notice. */
export function noticeLocation(code: NoticeCode): string {
  return `/?${NOTICE_PARAM}=${code}`;
}

/** Reads the notice from a query value. Anything that is not on the list is ignored. */
export function parseNotice(
  value: string | string[] | null | undefined,
): NoticeCode | undefined {
  if (typeof value !== "string") return undefined;
  return NOTICE_CODES.find((code) => code === value);
}
