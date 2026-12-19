import { randomBytes, timingSafeEqual } from "node:crypto";

/** The cookie that carries the `state` from /connect to /callback. */
export const STATE_COOKIE = "qbo_oauth_state";

/** A random, URL-safe value that cannot be guessed (32 bytes from the system's random source). */
export function createState(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Compares the `state` saved in the cookie with the one Intuit sent back. A missing or empty
 * value never matches. The length is checked first because `timingSafeEqual` throws when the
 * two buffers have different sizes.
 */
export function statesMatch(
  expected: string | null | undefined,
  received: string | null | undefined,
): boolean {
  if (!expected || !received) return false;

  const expectedBytes = Buffer.from(expected, "utf8");
  const receivedBytes = Buffer.from(received, "utf8");
  if (expectedBytes.length !== receivedBytes.length) return false;

  return timingSafeEqual(expectedBytes, receivedBytes);
}
