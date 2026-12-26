import { describe, expect, it } from "vitest";
import {
  countVendors,
  fetchVendors,
  MAX_PAGES,
  PAGE_SIZE,
  SANDBOX_HOST,
  type QuickBooksApiContext,
} from "./api";
import {
  QuickBooksApiError,
  QuickBooksResponseError,
  QuickBooksUnavailableError,
} from "./errors";
import {
  createFakeIntuit,
  queryOf,
  vendorQueryHandler,
} from "./testing/fake-intuit";

// Intuit is always a fake here. No test reaches the network.

const REALM = "test-realm-for-urls";
const SECRET_TEXT = "SECRET-BODY-TEXT-do-not-show";

const vendor = (n: number) => ({ Id: String(n), SyncToken: "0" });
const vendors = (count: number) =>
  Array.from({ length: count }, (_, i) => vendor(i + 1));

const context = (
  intuit: ReturnType<typeof createFakeIntuit>,
  timeoutMs?: number,
): QuickBooksApiContext => ({
  realmId: REALM,
  accessToken: "test-access-token",
  fetch: intuit.fetch,
  timeoutMs,
});

describe("the requests to Intuit", () => {
  it("asks the sandbox host, for this company, with minor version 75 and the token", async () => {
    const intuit = createFakeIntuit(vendorQueryHandler({ vendors: [] }));

    await fetchVendors(context(intuit));

    const [call] = intuit.calls;
    const url = new URL(call.url);
    expect(url.origin).toBe(SANDBOX_HOST);
    expect(url.origin).toBe("https://sandbox-quickbooks.api.intuit.com");
    expect(url.pathname).toBe(`/v3/company/${REALM}/query`);
    expect(url.searchParams.get("minorversion")).toBe("75");
    expect(call.headers.get("authorization")).toBe("Bearer test-access-token");
    expect(call.headers.get("accept")).toBe("application/json");
  });

  it("never follows a redirect and always sets a timeout", async () => {
    const intuit = createFakeIntuit(vendorQueryHandler({ vendors: [] }));

    await fetchVendors(context(intuit));
    await countVendors(context(intuit));

    for (const call of intuit.calls) {
      expect(call.init.redirect).toBe("error");
      expect(call.init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it("asks for active and inactive vendors, in a stable order", async () => {
    const intuit = createFakeIntuit(vendorQueryHandler({ vendors: [] }));

    await fetchVendors(context(intuit));

    expect(queryOf(intuit.calls[0])).toBe(
      "SELECT * FROM Vendor WHERE Active IN (true, false) ORDERBY Id STARTPOSITION 1 MAXRESULTS 1000",
    );
  });

  it("counts active and inactive vendors with the query Intuit documents", async () => {
    const intuit = createFakeIntuit(
      vendorQueryHandler({ vendors: [], totalCount: 26 }),
    );

    expect(await countVendors(context(intuit))).toBe(26);
    expect(queryOf(intuit.calls[0])).toBe(
      "SELECT COUNT(*) FROM Vendor WHERE Active IN (true, false)",
    );
    expect(new URL(intuit.calls[0].url).searchParams.get("minorversion")).toBe(
      "75",
    );
  });

  it("makes only GET requests", async () => {
    const intuit = createFakeIntuit(
      vendorQueryHandler({ vendors: vendors(PAGE_SIZE + 1) }),
    );

    await countVendors(context(intuit));
    await fetchVendors(context(intuit));

    expect(intuit.calls.length).toBeGreaterThanOrEqual(3);
    for (const call of intuit.calls) {
      expect(call.method).toBe("GET");
      expect(call.init.body).toBeUndefined();
    }
  });
});

describe("paging", () => {
  it("makes one request when the first page is not full", async () => {
    const intuit = createFakeIntuit(
      vendorQueryHandler({ vendors: vendors(26) }),
    );

    const result = await fetchVendors(context(intuit));

    expect(result).toHaveLength(26);
    expect(intuit.calls).toHaveLength(1);
  });

  it("asks for a second page when the first one has 1000", async () => {
    const intuit = createFakeIntuit(
      vendorQueryHandler({ vendors: vendors(PAGE_SIZE + 5) }),
    );

    const result = await fetchVendors(context(intuit));

    expect(result).toHaveLength(PAGE_SIZE + 5);
    expect(intuit.calls.map((call) => queryOf(call))).toEqual([
      expect.stringContaining("STARTPOSITION 1 MAXRESULTS 1000"),
      expect.stringContaining("STARTPOSITION 1001 MAXRESULTS 1000"),
    ]);
  });

  it("stops on an empty page after a full one, when Intuit leaves Vendor out", async () => {
    const intuit = createFakeIntuit(
      vendorQueryHandler({ vendors: vendors(PAGE_SIZE) }),
    );

    const result = await fetchVendors(context(intuit));

    expect(result).toHaveLength(PAGE_SIZE);
    expect(intuit.calls).toHaveLength(2);
  });

  it("returns an empty list when there is no vendor", async () => {
    const intuit = createFakeIntuit(vendorQueryHandler({ vendors: [] }));

    expect(await fetchVendors(context(intuit))).toEqual([]);
  });

  it("stops at the page limit instead of looping forever", async () => {
    // An Intuit that always answers with a full page.
    const intuit = createFakeIntuit(() => ({
      body: { QueryResponse: { Vendor: vendors(PAGE_SIZE) } },
    }));

    await expect(fetchVendors(context(intuit))).rejects.toThrow(
      QuickBooksResponseError,
    );
    expect(intuit.calls).toHaveLength(MAX_PAGES);
  });
});

describe("errors", () => {
  const fault = (code: string, type: string) => ({
    Fault: {
      Error: [{ Message: SECRET_TEXT, Detail: SECRET_TEXT, code }],
      type,
    },
    time: "2026-12-19T12:00:00.000-08:00",
  });

  async function failure(reply: { status?: number; body?: unknown }) {
    const intuit = createFakeIntuit(() => reply);
    try {
      await fetchVendors(context(intuit));
    } catch (error) {
      return error;
    }
    throw new Error("expected a failure");
  }

  it("turns a 401 into an API error with the status, and never the message of Intuit", async () => {
    const error = await failure({
      status: 401,
      body: fault("3200", "AUTHENTICATION"),
    });

    expect(error).toBeInstanceOf(QuickBooksApiError);
    expect(error).toMatchObject({
      status: 401,
      faultCode: "3200",
      faultType: "AUTHENTICATION",
    });
    expect((error as Error).message).toBe(
      "Intuit refused the request (HTTP 401, fault 3200, AUTHENTICATION).",
    );
    expect(JSON.stringify(error)).not.toContain(SECRET_TEXT);
  });

  it("drops a fault code or type that does not look like one", async () => {
    const error = await failure({
      status: 400,
      body: fault(`3200 ${SECRET_TEXT}`, `<script>${SECRET_TEXT}`),
    });

    expect(error).toBeInstanceOf(QuickBooksApiError);
    expect((error as Error).message).toBe(
      "Intuit refused the request (HTTP 400).",
    );
  });

  it("keeps only the status when the 4xx body is not JSON", async () => {
    const error = await failure({ status: 403, body: `<html>${SECRET_TEXT}` });

    expect((error as Error).message).toBe(
      "Intuit refused the request (HTTP 403).",
    );
  });

  it("tells to wait 60 seconds after a 429, and treats it as unavailable", async () => {
    const error = await failure({
      status: 429,
      body: fault("429", "ThrottleExceeded"),
    });

    expect(error).toBeInstanceOf(QuickBooksUnavailableError);
    expect((error as Error).message).toBe(
      "Intuit is not available right now (HTTP 429). Too many requests: wait 60 seconds and run the command again.",
    );
  });

  it.each([408, 500, 503])("treats %i as unavailable", async (status) => {
    const error = await failure({ status, body: fault("1", "SYSTEM") });

    expect(error).toBeInstanceOf(QuickBooksUnavailableError);
    expect((error as Error).message).toBe(
      `Intuit is not available right now (HTTP ${status}).`,
    );
    expect((error as Error).message).not.toContain(SECRET_TEXT);
  });

  it("treats a timeout as unavailable and names only the kind of error", async () => {
    const intuit = createFakeIntuit(() => new Promise(() => {}));

    const error = await fetchVendors(context(intuit, 20)).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(QuickBooksUnavailableError);
    expect((error as Error).message).toBe(
      "Could not reach Intuit (TimeoutError).",
    );
  });

  it("treats a network failure as unavailable without its message", async () => {
    const failing = (() => {
      throw new TypeError(`connect ECONNREFUSED ${SECRET_TEXT}`);
    }) as unknown as typeof fetch;

    const error = await fetchVendors({
      realmId: REALM,
      accessToken: "test-access-token",
      fetch: failing,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(QuickBooksUnavailableError);
    expect((error as Error).message).toBe(
      "Could not reach Intuit (TypeError).",
    );
  });

  it.each([
    ["text instead of JSON", `plain ${SECRET_TEXT}`],
    ["JSON that is not an object", "[1, 2]"],
    ["no QueryResponse", { something: SECRET_TEXT }],
    ["Vendor that is not a list", { QueryResponse: { Vendor: SECRET_TEXT } }],
  ])("rejects a 200 answer with %s, with fixed text", async (_name, body) => {
    const error = await failure({ status: 200, body });

    expect(error).toBeInstanceOf(QuickBooksResponseError);
    expect((error as Error).message).toBe(
      "Intuit sent an answer in an unexpected format.",
    );
  });

  it("rejects a count that is not a number", async () => {
    const intuit = createFakeIntuit(() => ({
      body: { QueryResponse: { totalCount: SECRET_TEXT } },
    }));

    const error = await countVendors(context(intuit)).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(QuickBooksResponseError);
    expect((error as Error).message).not.toContain(SECRET_TEXT);
  });
});
