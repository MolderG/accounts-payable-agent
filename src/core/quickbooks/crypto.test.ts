import { createCipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptToken, encryptToken, TokenCryptoError } from "./crypto";

// Placeholder values only. None of them is a real key or token.
const KEY = Buffer.alloc(32, 7);
const OTHER_KEY = Buffer.alloc(32, 8);
const TOKEN = "placeholder-access-token-0123456789";
const CONTEXT = { realmId: "realm-A", column: "access_token_encrypted" };

function parts(stored: string) {
  const [version, iv, tag, data] = stored.split(".");
  return { version, iv, tag, data };
}

/** Changes one character of a base64url piece so the bytes differ. */
function tamper(piece: string) {
  return (piece[0] === "A" ? "B" : "A") + piece.slice(1);
}

describe("encryptToken", () => {
  it("stores v1.<iv>.<tag>.<data> in base64url with a 12-byte IV and a 16-byte tag", () => {
    const stored = encryptToken(TOKEN, KEY, CONTEXT);

    const { version, iv, tag, data } = parts(stored);
    expect(stored.split(".")).toHaveLength(4);
    expect(version).toBe("v1");
    expect(Buffer.from(iv, "base64url")).toHaveLength(12);
    expect(Buffer.from(tag, "base64url")).toHaveLength(16);
    expect(Buffer.from(data, "base64url")).toHaveLength(
      Buffer.byteLength(TOKEN),
    );
    expect(stored).toMatch(
      /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
    );
  });

  it("uses a new random IV for each value, even for the same token", () => {
    const first = encryptToken(TOKEN, KEY, CONTEXT);
    const second = encryptToken(TOKEN, KEY, CONTEXT);

    expect(parts(first).iv).not.toBe(parts(second).iv);
    expect(first).not.toBe(second);
  });

  it("never contains the token in clear or in base64", () => {
    const stored = encryptToken(TOKEN, KEY, CONTEXT);

    expect(stored).not.toContain(TOKEN);
    expect(stored).not.toContain(Buffer.from(TOKEN).toString("base64"));
    expect(stored).not.toContain(Buffer.from(TOKEN).toString("base64url"));
  });

  it("refuses a key that is not 32 bytes", () => {
    expect(() => encryptToken(TOKEN, Buffer.alloc(31), CONTEXT)).toThrow(
      TokenCryptoError,
    );
    expect(() => encryptToken(TOKEN, Buffer.alloc(33), CONTEXT)).toThrow(
      TokenCryptoError,
    );
  });
});

describe("decryptToken", () => {
  it("returns the original token", () => {
    const stored = encryptToken(TOKEN, KEY, CONTEXT);

    expect(decryptToken(stored, KEY, CONTEXT)).toBe(TOKEN);
  });

  it("binds the company id and the column name as additional authenticated data", () => {
    // Built by hand with node:crypto, so the format in ADR-0004 is checked on its own.
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", KEY, iv);
    cipher.setAAD(Buffer.from(`${CONTEXT.column}:${CONTEXT.realmId}`));
    const data = Buffer.concat([cipher.update(TOKEN, "utf8"), cipher.final()]);
    const stored = [
      "v1",
      iv.toString("base64url"),
      cipher.getAuthTag().toString("base64url"),
      data.toString("base64url"),
    ].join(".");

    expect(decryptToken(stored, KEY, CONTEXT)).toBe(TOKEN);
  });

  it("fails with the wrong key", () => {
    const stored = encryptToken(TOKEN, KEY, CONTEXT);

    expect(() => decryptToken(stored, OTHER_KEY, CONTEXT)).toThrow(
      TokenCryptoError,
    );
  });

  it.each(["iv", "tag", "data"] as const)(
    "fails when the %s was changed",
    (piece) => {
      const stored = encryptToken(TOKEN, KEY, CONTEXT);
      const changed = { ...parts(stored) };
      changed[piece] = tamper(changed[piece]);
      const altered = [
        changed.version,
        changed.iv,
        changed.tag,
        changed.data,
      ].join(".");

      expect(() => decryptToken(altered, KEY, CONTEXT)).toThrow(
        TokenCryptoError,
      );
    },
  );

  it("fails when the value was copied to another company", () => {
    const stored = encryptToken(TOKEN, KEY, CONTEXT);

    expect(() =>
      decryptToken(stored, KEY, { ...CONTEXT, realmId: "realm-B" }),
    ).toThrow(TokenCryptoError);
  });

  it("fails when the value was moved to another column", () => {
    const stored = encryptToken(TOKEN, KEY, CONTEXT);

    expect(() =>
      decryptToken(stored, KEY, {
        ...CONTEXT,
        column: "refresh_token_encrypted",
      }),
    ).toThrow(TokenCryptoError);
  });

  it.each([
    ["an empty value", ""],
    ["plain text", TOKEN],
    ["an unknown version", "v2.AAAA.BBBB.CCCC"],
    ["too few parts", "v1.AAAA.BBBB"],
    ["too many parts", "v1.AAAA.BBBB.CCCC.DDDD"],
  ])("refuses %s", (_name, stored) => {
    expect(() => decryptToken(stored, KEY, CONTEXT)).toThrow(TokenCryptoError);
  });

  it("refuses an IV that is not 12 bytes and a tag that is not 16 bytes", () => {
    const { iv, tag, data } = parts(encryptToken(TOKEN, KEY, CONTEXT));
    const shortIv = Buffer.from(iv, "base64url")
      .subarray(0, 8)
      .toString("base64url");
    const shortTag = Buffer.from(tag, "base64url")
      .subarray(0, 8)
      .toString("base64url");

    expect(() =>
      decryptToken(`v1.${shortIv}.${tag}.${data}`, KEY, CONTEXT),
    ).toThrow(TokenCryptoError);
    expect(() =>
      decryptToken(`v1.${iv}.${shortTag}.${data}`, KEY, CONTEXT),
    ).toThrow(TokenCryptoError);
  });

  it("never puts the token, the key or the stored value in the error message", () => {
    const stored = encryptToken(TOKEN, KEY, CONTEXT);
    const attempts = [
      () => decryptToken(stored, OTHER_KEY, CONTEXT),
      () => decryptToken(`${stored}x`, KEY, CONTEXT),
      () => decryptToken(TOKEN, KEY, CONTEXT),
      () => decryptToken(stored, Buffer.alloc(5), CONTEXT),
    ];

    for (const attempt of attempts) {
      let message = "";
      try {
        attempt();
      } catch (error) {
        message = `${(error as Error).name} ${(error as Error).message}`;
      }
      expect(message).not.toBe("");
      expect(message).not.toContain(TOKEN);
      expect(message).not.toContain(stored);
      expect(message).not.toContain(KEY.toString("base64"));
      expect(message).not.toContain(KEY.toString("hex"));
    }
  });
});
