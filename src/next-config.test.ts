import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

// A guard for a security fix. `next dev` prints every request with its query string, and the
// OAuth callback URL carries the authorization `code` and the `state`. Next tests each regex
// against `request.url`, which is the path plus the query string.

const ignored = (url: string) => {
  const patterns = nextConfig.logging;
  if (!patterns || !patterns.incomingRequests) return false;
  if (typeof patterns.incomingRequests === "boolean") return false;
  return (patterns.incomingRequests.ignore ?? []).some((regex) =>
    regex.test(url),
  );
};

describe("the dev request log", () => {
  it("never prints the OAuth callback, with its code and state in the query", () => {
    expect(
      ignored("/api/quickbooks/callback?code=abc&state=xyz&realmId=1"),
    ).toBe(true);
    expect(ignored("/api/quickbooks/callback")).toBe(true);
  });

  it("keeps the other requests in the log", () => {
    expect(ignored("/api/quickbooks/connect")).toBe(false);
    expect(ignored("/")).toBe(false);
    expect(ignored("/?quickbooks=connected")).toBe(false);
    // A look-alike path is not the callback.
    expect(ignored("/other/api/quickbooks/callback?code=abc")).toBe(false);
  });
});
