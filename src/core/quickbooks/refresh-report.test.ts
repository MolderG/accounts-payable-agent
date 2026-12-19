import { describe, expect, it } from "vitest";
import { EnvError } from "../env";
import { decryptToken, encryptToken, TokenCryptoError } from "./crypto";
import {
  NeedsReconnectError,
  NotConnectedError,
  QuickBooksUnavailableError,
  TokenRequestError,
} from "./errors";
import { describeRefreshError, formatTimes } from "./refresh-report";

describe("describeRefreshError", () => {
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
    expect(describeRefreshError(error)).toBe(
      "TOKEN_ENCRYPTION_KEY does not match the saved tokens. Connect again from the home page.",
    );
  });

  it("does not send a key problem to the database", () => {
    const text = describeRefreshError(new TokenCryptoError("fixed text"));

    expect(text).not.toContain("database");
    expect(text).not.toContain("docker");
  });

  it("explains a missing connection and where to connect", () => {
    expect(describeRefreshError(new NotConnectedError())).toContain(
      "http://localhost:3000",
    );
  });

  it("explains a connection that needs a reconnect", () => {
    const text = describeRefreshError(new NeedsReconnectError());

    expect(text).toContain("Reconnect");
    expect(text).toContain("http://localhost:3000");
  });

  it("passes on the fixed message of the other QuickBooks errors", () => {
    expect(
      describeRefreshError(
        new QuickBooksUnavailableError(
          "Could not reach Intuit (TimeoutError).",
        ),
      ),
    ).toBe("Could not reach Intuit (TimeoutError).");
    expect(
      describeRefreshError(
        new TokenRequestError(
          "Intuit refused the token request (HTTP 401, invalid_client).",
          401,
        ),
      ),
    ).toContain("invalid_client");
  });

  it("names the variables of an environment error and never their values", () => {
    const text = describeRefreshError(new EnvError(["QUICKBOOKS_CLIENT_ID"]));

    expect(text).toContain("QUICKBOOKS_CLIENT_ID");
  });

  it("suggests starting the database when the connection was refused, and shows the code", () => {
    const error = Object.assign(
      new Error("connect ECONNREFUSED 127.0.0.1:5432"),
      {
        code: "ECONNREFUSED",
      },
    );

    const text = describeRefreshError(error);

    expect(text).toContain("ECONNREFUSED");
    expect(text).toContain("docker compose up -d");
    // Not the message: it can carry the host, the user and the password.
    expect(text).not.toContain("127.0.0.1");
  });

  it("does not blame the database for an error that has nothing to do with it", () => {
    const text = describeRefreshError(new RangeError("something else"));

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
