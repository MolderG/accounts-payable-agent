import { describe, expect, it } from "vitest";
import { EnvError } from "../env";
import { parseQuickBooksConfig } from "./config";

// Placeholder values only. None of them is a real credential.
const KEY = Buffer.alloc(32, 7).toString("base64");
const VALID = {
  QUICKBOOKS_CLIENT_ID: "placeholder-client-id",
  QUICKBOOKS_CLIENT_SECRET: "placeholder-client-secret",
  QUICKBOOKS_REDIRECT_URI: "http://localhost:3000/api/quickbooks/callback",
  TOKEN_ENCRYPTION_KEY: KEY,
};

function messageOf(source: Record<string, string | undefined>) {
  try {
    parseQuickBooksConfig(source);
  } catch (error) {
    return (error as Error).message;
  }
  return "";
}

describe("parseQuickBooksConfig", () => {
  it("reads the four variables and decodes the key to 32 bytes", () => {
    const config = parseQuickBooksConfig(VALID);

    expect(config.clientId).toBe(VALID.QUICKBOOKS_CLIENT_ID);
    expect(config.clientSecret).toBe(VALID.QUICKBOOKS_CLIENT_SECRET);
    expect(config.redirectUri).toBe(VALID.QUICKBOOKS_REDIRECT_URI);
    expect(config.encryptionKey).toEqual(Buffer.alloc(32, 7));
  });

  it.each([
    "QUICKBOOKS_CLIENT_ID",
    "QUICKBOOKS_CLIENT_SECRET",
    "QUICKBOOKS_REDIRECT_URI",
    "TOKEN_ENCRYPTION_KEY",
  ])("names %s in the error when it is missing", (name) => {
    const source = { ...VALID, [name]: undefined };

    expect(() => parseQuickBooksConfig(source)).toThrow(EnvError);
    expect(messageOf(source)).toContain(name);
  });

  it("treats an empty variable as missing, like the rest of the app", () => {
    // .env.example ships these variables empty.
    expect(messageOf({ ...VALID, QUICKBOOKS_CLIENT_ID: "" })).toContain(
      "QUICKBOOKS_CLIENT_ID",
    );
  });

  it("names every variable that is wrong, not only the first one", () => {
    const message = messageOf({});

    for (const name of Object.keys(VALID)) expect(message).toContain(name);
  });

  it.each([
    ["31 bytes", Buffer.alloc(31, 1).toString("base64")],
    ["33 bytes", Buffer.alloc(33, 1).toString("base64")],
    ["text that is not base64", "this is not base64 at all!!"],
    [
      "base64url instead of base64",
      "-_-_-_-_-_-_-_-_-_-_-_-_-_-_-_-_-_-_-_-_-_8=",
    ],
    ["the 32 bytes as hex", Buffer.alloc(32, 7).toString("hex")],
  ])("refuses a TOKEN_ENCRYPTION_KEY with %s", (_name, key) => {
    const source = { ...VALID, TOKEN_ENCRYPTION_KEY: key };

    expect(() => parseQuickBooksConfig(source)).toThrow(/TOKEN_ENCRYPTION_KEY/);
  });

  it("refuses a redirect URI that is not http or https", () => {
    expect(() =>
      parseQuickBooksConfig({
        ...VALID,
        QUICKBOOKS_REDIRECT_URI: "ftp://localhost/callback",
      }),
    ).toThrow(/QUICKBOOKS_REDIRECT_URI/);
  });

  it("never shows a value in the error", () => {
    const source = {
      QUICKBOOKS_CLIENT_ID: "client-id-must-not-leak",
      QUICKBOOKS_CLIENT_SECRET: "client-secret-must-not-leak",
      QUICKBOOKS_REDIRECT_URI: "not-a-url-must-not-leak",
      TOKEN_ENCRYPTION_KEY: "key-must-not-leak",
    };

    const message = messageOf(source);

    expect(message).toContain("QUICKBOOKS_REDIRECT_URI");
    expect(message).toContain("TOKEN_ENCRYPTION_KEY");
    for (const value of Object.values(source)) {
      expect(message).not.toContain(value);
    }
  });
});
