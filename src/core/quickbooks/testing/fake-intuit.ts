// A fake Intuit token endpoint for tests. It is passed in as the `fetch` of the code under
// test, so no test ever reaches the real Intuit. Not imported by any production code.

/** What the code under test sent to the "token endpoint". */
export type IntuitCall = {
  url: string;
  method: string;
  headers: Headers;
  /** The form-encoded body, already parsed. */
  form: URLSearchParams;
  /** The request options, to check things like the timeout signal and `redirect`. */
  init: RequestInit;
};

export type FakeReply = {
  status?: number;
  /** An object is sent as JSON. A string is sent as it is (to test a broken answer). */
  body?: unknown;
};

export type Handler = (
  call: IntuitCall,
  callNumber: number,
) => FakeReply | Promise<FakeReply>;

function rejectWhenAborted(signal: AbortSignal | null | undefined) {
  return new Promise<never>((_resolve, reject) => {
    if (!signal) return;
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}

export function createFakeIntuit(handler: Handler) {
  const calls: IntuitCall[] = [];

  const fakeFetch = async (
    input: Parameters<typeof fetch>[0],
    init: RequestInit = {},
  ): Promise<Response> => {
    const call: IntuitCall = {
      url: String(input),
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      form: new URLSearchParams(String(init.body ?? "")),
      init,
    };
    calls.push(call);

    // Like the real fetch, a call that takes too long ends when its signal fires.
    const reply = await Promise.race([
      Promise.resolve(handler(call, calls.length)),
      rejectWhenAborted(init.signal),
    ]);
    const body =
      typeof reply.body === "string"
        ? reply.body
        : JSON.stringify(reply.body ?? {});
    return new Response(body, {
      status: reply.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };

  return { fetch: fakeFetch as typeof fetch, calls };
}

/** A successful answer of the token endpoint, in the shape Intuit documents. */
export function tokenReply(
  overrides: Record<string, unknown> = {},
  status = 200,
): FakeReply {
  return {
    status,
    body: {
      access_token: "fake-access-token",
      refresh_token: "fake-refresh-token",
      token_type: "bearer",
      expires_in: 3600,
      x_refresh_token_expires_in: 8640000,
      x_refresh_token_hard_expires_in: 157680000,
      ...overrides,
    },
  };
}

/** A refusal in the OAuth 2.0 format: HTTP 400 with `{"error": "invalid_grant"}`. */
export function errorReply(error: string, status = 400): FakeReply {
  return { status, body: { error } };
}

/** The query of a call to `/v3/company/<realm>/query`, decoded. */
export function queryOf(call: IntuitCall): string {
  return new URL(call.url).searchParams.get("query") ?? "";
}

/**
 * A fake of the Intuit query endpoint for Vendor. It understands `COUNT(*)`, `STARTPOSITION` and
 * `MAXRESULTS`, and leaves `Vendor` out of an empty page like the real one does.
 */
export function vendorQueryHandler(options: {
  vendors: readonly unknown[];
  /** What `COUNT(*)` answers. Defaults to the number of vendors. */
  totalCount?: number;
}): Handler {
  return (call) => {
    const query = queryOf(call);
    if (/^SELECT COUNT\(\*\) FROM Vendor\b/.test(query)) {
      return {
        body: {
          QueryResponse: {
            totalCount: options.totalCount ?? options.vendors.length,
          },
        },
      };
    }
    const start = Number(/STARTPOSITION (\d+)/.exec(query)?.[1] ?? 1);
    const max = Number(/MAXRESULTS (\d+)/.exec(query)?.[1] ?? 100);
    const page = options.vendors.slice(start - 1, start - 1 + max);
    return {
      body: {
        QueryResponse: {
          ...(page.length > 0 ? { Vendor: page } : {}),
          startPosition: start,
          maxResults: page.length,
        },
      },
    };
  };
}
