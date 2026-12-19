import { z } from "zod";
import { EnvError, emptyToUndefined } from "../env";

// The QuickBooks variables are checked here, not in `env.ts`, on purpose: the app, the build
// and the tests must run without them. Only the QuickBooks routes and `pnpm quickbooks:refresh`
// call `getQuickBooksConfig()`, and only then do the four variables become required.

const KEY_BYTES = 32;

// The key is base64 text that decodes to exactly 32 bytes (`openssl rand -base64 32`).
// Buffer.from is lenient with base64, so the decoded bytes are encoded again and compared:
// that rejects text that is not base64, hex, base64url and anything else that is not canonical.
const encryptionKey = z
  .string()
  .refine((value) => {
    const bytes = Buffer.from(value, "base64");
    return bytes.length === KEY_BYTES && bytes.toString("base64") === value;
  })
  .transform((value) => Buffer.from(value, "base64"));

const required = z.preprocess(emptyToUndefined, z.string().min(1));

const quickBooksEnvSchema = z.object({
  QUICKBOOKS_CLIENT_ID: required,
  QUICKBOOKS_CLIENT_SECRET: required,
  // Must be identical to the Redirect URI saved in the Intuit developer portal.
  QUICKBOOKS_REDIRECT_URI: z.preprocess(
    emptyToUndefined,
    z.url({ protocol: /^https?$/ }),
  ),
  TOKEN_ENCRYPTION_KEY: z.preprocess(emptyToUndefined, encryptionKey),
});

export type QuickBooksConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** 32 bytes, for AES-256-GCM. */
  encryptionKey: Buffer;
};

/**
 * Validates the QuickBooks variables. The error names the variables that failed and never
 * includes their values, so it is safe to log.
 */
export function parseQuickBooksConfig(
  source: Record<string, string | undefined>,
): QuickBooksConfig {
  const result = quickBooksEnvSchema.safeParse(source);
  if (!result.success) {
    const names = new Set(
      result.error.issues.map((issue) => String(issue.path[0])),
    );
    throw new EnvError([...names]);
  }

  return {
    clientId: result.data.QUICKBOOKS_CLIENT_ID,
    clientSecret: result.data.QUICKBOOKS_CLIENT_SECRET,
    redirectUri: result.data.QUICKBOOKS_REDIRECT_URI,
    encryptionKey: result.data.TOKEN_ENCRYPTION_KEY,
  };
}

/** Reads and validates `process.env`. Call it where the QuickBooks values are needed, not at import time. */
export function getQuickBooksConfig(): QuickBooksConfig {
  return parseQuickBooksConfig(process.env);
}
