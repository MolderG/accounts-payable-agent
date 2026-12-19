import { desc, eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { describeError } from "../error-kind";
import {
  quickbooksConnections,
  type QuickBooksConnection,
} from "../../db/schema";
import type { QuickBooksConfig } from "./config";
import { encryptToken, TOKEN_COLUMNS } from "./crypto";
import type { TokenSet } from "./oauth";

export type ConnectionStoreDeps = {
  db: Db;
  config: QuickBooksConfig;
  now: () => Date;
};

/**
 * Saves the result of the connect flow. The tokens are encrypted here, so the database only
 * ever receives ciphertext. Connecting a company that is already saved replaces its row, which
 * is how a connection that needs a reconnect gets back to `connected`.
 */
export async function saveConnection(
  { db, config, now }: ConnectionStoreDeps,
  realmId: string,
  tokens: TokenSet,
): Promise<void> {
  const at = now();
  const values = {
    accessTokenEncrypted: encryptToken(
      tokens.accessToken,
      config.encryptionKey,
      {
        realmId,
        column: TOKEN_COLUMNS.access,
      },
    ),
    refreshTokenEncrypted: encryptToken(
      tokens.refreshToken,
      config.encryptionKey,
      { realmId, column: TOKEN_COLUMNS.refresh },
    ),
    accessTokenExpiresAt: tokens.accessTokenExpiresAt,
    refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
    refreshTokenHardExpiresAt: tokens.refreshTokenHardExpiresAt,
    status: "connected" as const,
    connectedAt: at,
    updatedAt: at,
  };

  await db
    .insert(quickbooksConnections)
    .values({ realmId, createdAt: at, ...values })
    .onConflictDoUpdate({ target: quickbooksConnections.realmId, set: values });
}

export async function getConnection(
  db: Db,
  realmId: string,
): Promise<QuickBooksConnection | undefined> {
  const [found] = await db
    .select()
    .from(quickbooksConnections)
    .where(eq(quickbooksConnections.realmId, realmId));
  return found;
}

/** The connection that was made last. Entrega 1 has one company, so this is the one in use. */
export async function getLatestConnection(
  db: Db,
): Promise<QuickBooksConnection | undefined> {
  const [found] = await db
    .select()
    .from(quickbooksConnections)
    .orderBy(desc(quickbooksConnections.connectedAt))
    .limit(1);
  return found;
}

/** What the home page needs to know. It never holds a token. */
export type ConnectionSummary =
  | { state: "not_connected" }
  | {
      state: "connected" | "needs_reconnect";
      realmId: string;
      connectedAt: Date;
      accessTokenExpiresAt: Date;
    };

export function summarize(
  connection: QuickBooksConnection | undefined,
): ConnectionSummary {
  if (!connection) return { state: "not_connected" };
  return {
    state: connection.status,
    realmId: connection.realmId,
    connectedAt: connection.connectedAt,
    accessTokenExpiresAt: connection.accessTokenExpiresAt,
  };
}

/** What the home page shows. `unavailable` means the database did not answer. */
export type ConnectionView = ConnectionSummary | { state: "unavailable" };

/**
 * Reads the connection for the home page. When the database cannot be reached, the page still
 * loads: it shows the `unavailable` state, and the log says what kind of error it was (for
 * example `Error, ECONNREFUSED`) without its message, which could hold the connection URL.
 */
export async function loadConnectionView(
  getDb: () => Db,
  log: (message: string) => void = (message) => console.error(message),
): Promise<ConnectionView> {
  try {
    return summarize(await getLatestConnection(getDb()));
  } catch (error) {
    log(
      `[quickbooks] Could not read the connection (${describeError(error)}).`,
    );
    return { state: "unavailable" };
  }
}
