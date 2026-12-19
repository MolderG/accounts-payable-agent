import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// AES-256-GCM from node:crypto, as decided in ADR-0004. A stored value looks like
// `v1.<iv>.<auth tag>.<ciphertext>`, each piece in base64url. The `v1` prefix leaves room
// for a later key change.
const VERSION = "v1";
const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** The two columns that hold a token. Their names are part of what the cipher authenticates. */
export const TOKEN_COLUMNS = {
  access: "access_token_encrypted",
  refresh: "refresh_token_encrypted",
} as const;

export type TokenContext = {
  /** The QuickBooks company the value belongs to. */
  realmId: string;
  /** The column the value is stored in. */
  column: string;
};

/**
 * Raised when a value cannot be encrypted or decrypted. The message is fixed on purpose: it
 * never contains the token, the key or the stored value, so it is safe to log.
 */
export class TokenCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenCryptoError";
  }
}

// The company id and the column name are bound to the value as additional authenticated data
// (AAD). A value copied to another row or column then fails to decrypt. Column names have no
// ":", so the pair cannot be read in two ways.
function additionalData({ realmId, column }: TokenContext) {
  return Buffer.from(`${column}:${realmId}`, "utf8");
}

function assertKey(key: Buffer) {
  if (key.length !== KEY_BYTES) {
    throw new TokenCryptoError("The encryption key must be 32 bytes.");
  }
}

export function encryptToken(
  plaintext: string,
  key: Buffer,
  context: TokenContext,
): string {
  assertKey(key);

  // A new random IV for every value. Never reuse an IV with the same key.
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(additionalData(context));
  const data = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);

  return [
    VERSION,
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    data.toString("base64url"),
  ].join(".");
}

/**
 * Decrypts a stored value. A wrong key, changed data, a value from another company or column,
 * and anything that is not in the `v1` format all raise `TokenCryptoError`. The caller never
 * gets a value it could not verify.
 */
export function decryptToken(
  stored: string,
  key: Buffer,
  context: TokenContext,
): string {
  assertKey(key);

  const pieces = stored.split(".");
  if (pieces.length !== 4 || pieces[0] !== VERSION) {
    throw new TokenCryptoError(
      "The stored token is not in the expected format.",
    );
  }
  const iv = Buffer.from(pieces[1], "base64url");
  const tag = Buffer.from(pieces[2], "base64url");
  const data = Buffer.from(pieces[3], "base64url");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new TokenCryptoError(
      "The stored token is not in the expected format.",
    );
  }

  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(additionalData(context));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString(
      "utf8",
    );
  } catch {
    // Node's own message is dropped on purpose. It is not needed and keeps the error fixed.
    throw new TokenCryptoError(
      "The stored token could not be verified (wrong key or changed data).",
    );
  }
}
