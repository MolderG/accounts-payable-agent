import { z } from "zod";
import {
  QuickBooksApiError,
  QuickBooksResponseError,
  QuickBooksUnavailableError,
} from "./errors";

// The read side of the QuickBooks Accounting API (MOL-9). Only GET requests, and only to the
// sandbox: the host is a constant on purpose. There is no production host in the code.
// Intuit's "Query operations" and "Minor versions" pages are the source for everything below.
export const SANDBOX_HOST = "https://sandbox-quickbooks.api.intuit.com";

/** Minor version 75 is the minimum Intuit accepts since 1 August 2025. Sent on every request. */
export const MINOR_VERSION = "75";

/** The most rows Intuit sends in one page. Without MAXRESULTS it sends 100. */
export const PAGE_SIZE = 1000;

/** A cap on the pages of one read, so a misbehaving answer can never become an endless loop. */
export const MAX_PAGES = 100;

const DEFAULT_TIMEOUT_MS = 10_000;

/** Intuit allows 500 requests a minute per company. After a 429, a minute is the right wait. */
const WAIT_AFTER_429_SECONDS = 60;

/** What every call needs. The network is passed in, as in the rest of `src/core/quickbooks`. */
export type QuickBooksApiContext = {
  realmId: string;
  accessToken: string;
  fetch: typeof fetch;
  /** How long to wait for Intuit. Defaults to 10 seconds. */
  timeoutMs?: number;
};

const UNEXPECTED_FORMAT = "Intuit sent an answer in an unexpected format.";

// `WHERE Active IN (true, false)` is how Intuit says "inactive ones too". Without a filter the
// documentation does not say whether inactive ones come back.
const ALL_VENDORS = "FROM Vendor WHERE Active IN (true, false)";

// Fault codes look like 3200 and types like AUTHENTICATION or ValidationFault. Anything else is
// dropped, so a strange answer can never end up in an error message.
const FAULT_CODE = /^[0-9]{1,10}$/;
const FAULT_TYPE = /^[A-Za-z_]{1,40}$/;

function pick(value: unknown, ...keys: string[]): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  for (const key of keys) {
    if (key in value) return (value as Record<string, unknown>)[key];
  }
  return undefined;
}

// Intuit writes `Fault` in query answers and `fault` in some authentication answers.
function readFault(text: string): { code?: string; type?: string } {
  try {
    const fault = pick(JSON.parse(text) as unknown, "Fault", "fault");
    const first = pick(fault, "Error", "error");
    const code = pick(Array.isArray(first) ? first[0] : undefined, "code");
    const type = pick(fault, "type");
    return {
      code:
        typeof code === "string" && FAULT_CODE.test(code) ? code : undefined,
      type:
        typeof type === "string" && FAULT_TYPE.test(type) ? type : undefined,
    };
  } catch {
    return {};
  }
}

/** Sends one query and returns its `QueryResponse`. Throws only errors that are safe to show. */
async function runQuery(
  context: QuickBooksApiContext,
  select: string,
): Promise<Record<string, unknown>> {
  const url =
    `${SANDBOX_HOST}/v3/company/${encodeURIComponent(context.realmId)}/query` +
    `?query=${encodeURIComponent(select)}&minorversion=${MINOR_VERSION}`;

  let response: Response;
  let text: string;
  try {
    response = await context.fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${context.accessToken}`,
        Accept: "application/json",
      },
      // Never follow a redirect: it would carry the Authorization header to another host.
      redirect: "error",
      signal: AbortSignal.timeout(context.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
    text = await response.text();
  } catch (error) {
    // Only the kind of failure is kept (for example TimeoutError), not its message.
    const kind = error instanceof Error ? error.name : "unknown error";
    throw new QuickBooksUnavailableError(`Could not reach Intuit (${kind}).`);
  }

  if (response.status === 429) {
    throw new QuickBooksUnavailableError(
      `Intuit is not available right now (HTTP 429). Too many requests: wait ${WAIT_AFTER_429_SECONDS} seconds and run the command again.`,
    );
  }
  if (response.status >= 500 || response.status === 408) {
    throw new QuickBooksUnavailableError(
      `Intuit is not available right now (HTTP ${response.status}).`,
    );
  }
  if (!response.ok) {
    const fault = readFault(text);
    const detail = [
      `HTTP ${response.status}`,
      fault.code ? `fault ${fault.code}` : undefined,
      fault.type,
    ]
      .filter(Boolean)
      .join(", ");
    throw new QuickBooksApiError(
      `Intuit refused the request (${detail}).`,
      response.status,
      fault,
    );
  }

  try {
    const queryResponse = pick(JSON.parse(text) as unknown, "QueryResponse");
    if (typeof queryResponse === "object" && queryResponse !== null) {
      return queryResponse as Record<string, unknown>;
    }
  } catch {
    // Falls through to the fixed message below.
  }
  throw new QuickBooksResponseError(UNEXPECTED_FORMAT);
}

const countSchema = z.object({ totalCount: z.number().int().nonnegative() });
const pageSchema = z.object({ Vendor: z.array(z.unknown()).optional() });

/** How many vendors QuickBooks says it has, active and inactive. */
export async function countVendors(
  context: QuickBooksApiContext,
): Promise<number> {
  const answer = await runQuery(context, `SELECT COUNT(*) ${ALL_VENDORS}`);
  const parsed = countSchema.safeParse(answer);
  if (!parsed.success) throw new QuickBooksResponseError(UNEXPECTED_FORMAT);
  return parsed.data.totalCount;
}

/**
 * Reads every vendor, active and inactive, page by page. The items are returned as they came:
 * `vendors.ts` checks and maps them. A page with fewer than 1000 items is the last one.
 */
export async function fetchVendors(
  context: QuickBooksApiContext,
): Promise<unknown[]> {
  const all: unknown[] = [];

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const start = page * PAGE_SIZE + 1; // Intuit counts from 1
    const answer = await runQuery(
      context,
      // ORDERBY Id keeps the pages from overlapping while the same data is read twice. It
      // works on Vendor in the sandbox, although Intuit does not list the field for it.
      `SELECT * ${ALL_VENDORS} ORDERBY Id STARTPOSITION ${start} MAXRESULTS ${PAGE_SIZE}`,
    );
    const parsed = pageSchema.safeParse(answer);
    if (!parsed.success) throw new QuickBooksResponseError(UNEXPECTED_FORMAT);

    // `Vendor` is missing, not empty, when there is nothing to send.
    const items = parsed.data.Vendor ?? [];
    all.push(...items);
    if (items.length < PAGE_SIZE) return all;
  }

  throw new QuickBooksResponseError(
    `Intuit kept sending full pages after ${MAX_PAGES} pages, so the read was stopped.`,
  );
}
