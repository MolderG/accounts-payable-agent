import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EnvError } from "../env";
import { decryptToken, encryptToken, TokenCryptoError } from "./crypto";
import {
  NeedsReconnectError,
  NotConnectedError,
  QuickBooksApiError,
  QuickBooksUnavailableError,
  TokenRequestError,
} from "./errors";
import { describeCommandError, formatTimes } from "./refresh-report";

describe("describeCommandError", () => {
  it("tells the user to connect again when the encryption key does not match the saved tokens", () => {
    // The real situation: the tokens were saved with one key and the app now has another.
    const saved = encryptToken("placeholder-token", Buffer.alloc(32, 1), {
      realmId: "test-realm",
      column: "access_token_encrypted",
    });
    let error: unknown;
    try {
      decryptToken(saved, Buffer.alloc(32, 2), {
        realmId: "test-realm",
        column: "access_token_encrypted",
      });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(TokenCryptoError);
    expect(describeCommandError(error)).toBe(
      'TOKEN_ENCRYPTION_KEY does not match the saved tokens. Open http://localhost:3000 and select "Connect again".',
    );
  });

  it("does not send a key problem to the database", () => {
    const text = describeCommandError(new TokenCryptoError("fixed text"));

    expect(text).not.toContain("database");
    expect(text).not.toContain("docker");
  });

  it("explains a missing connection and names the button the page shows", () => {
    expect(describeCommandError(new NotConnectedError())).toBe(
      'No QuickBooks connection is saved. Start the app (pnpm dev), open http://localhost:3000 and select "Connect to QuickBooks".',
    );
  });

  it("explains a connection that needs a reconnect and names the button the page shows", () => {
    expect(describeCommandError(new NeedsReconnectError())).toBe(
      'Intuit no longer accepts the saved connection. Open http://localhost:3000 and select "Reconnect to QuickBooks".',
    );
  });

  it("sends a 401 to the button the page shows while it still says Connected", () => {
    const text = describeCommandError(
      new QuickBooksApiError("Intuit refused the request (HTTP 401).", 401),
    );

    expect(text).toBe(
      'Intuit refused the request (HTTP 401). The saved access was probably revoked. Open http://localhost:3000 and select "Connect again".',
    );
  });

  it("does not add a connect hint to another refusal", () => {
    expect(
      describeCommandError(
        new QuickBooksApiError("Intuit refused the request (HTTP 400).", 400),
      ),
    ).toBe("Intuit refused the request (HTTP 400).");
  });

  it("names only buttons that the home page really has", () => {
    // The messages above and the README quote the button names. If the page changes them,
    // this fails, so the text cannot drift away from the screen.
    const page = readFileSync(
      "src/components/quickbooks-connection.tsx",
      "utf8",
    );
    for (const label of [
      "Connect to QuickBooks",
      "Reconnect to QuickBooks",
      "Connect again",
    ]) {
      expect(page).toContain(label);
    }
  });

  it("passes on the fixed message of the other QuickBooks errors", () => {
    expect(
      describeCommandError(
        new QuickBooksUnavailableError(
          "Could not reach Intuit (TimeoutError).",
        ),
      ),
    ).toBe("Could not reach Intuit (TimeoutError).");
    expect(
      describeCommandError(
        new TokenRequestError(
          "Intuit refused the token request (HTTP 401, invalid_client).",
          401,
        ),
      ),
    ).toContain("invalid_client");
  });

  it("names the variables of an environment error and never their values", () => {
    const text = describeCommandError(new EnvError(["QUICKBOOKS_CLIENT_ID"]));

    expect(text).toContain("QUICKBOOKS_CLIENT_ID");
  });

  it("suggests starting the database when the connection was refused, and shows the code", () => {
    const error = Object.assign(
      new Error("connect ECONNREFUSED 127.0.0.1:5432"),
      {
        code: "ECONNREFUSED",
      },
    );

    const text = describeCommandError(error);

    expect(text).toContain("ECONNREFUSED");
    expect(text).toContain("docker compose up -d");
    // Not the message: it can carry the host, the user and the password.
    expect(text).not.toContain("127.0.0.1");
  });

  it("does not blame the database for an error that has nothing to do with it", () => {
    const text = describeCommandError(new RangeError("something else"));

    expect(text).toContain("RangeError");
    expect(text).not.toContain("database");
    expect(text).not.toContain("something else");
  });
});

describe("formatTimes", () => {
  const times = {
    accessTokenExpiresAt: new Date("2026-12-19T15:00:00.000Z"),
    refreshTokenExpiresAt: new Date("2027-03-29T14:00:00.000Z"),
    refreshTokenHardExpiresAt: null,
    updatedAt: new Date("2026-12-19T14:00:00.000Z"),
  };

  it("prints the times, with a label", () => {
    const lines = formatTimes("Before:", times);

    expect(lines[0]).toBe("Before:");
    expect(lines.join("\n")).toContain("2026-12-19T15:00:00.000Z");
    expect(lines.join("\n")).toContain("2027-03-29T14:00:00.000Z");
    expect(lines.join("\n")).toContain("2026-12-19T14:00:00.000Z");
  });

  it("says so when Intuit did not send the 5-year limit", () => {
    expect(formatTimes("After:", times).join("\n")).toContain(
      "not sent by Intuit",
    );
  });
});
