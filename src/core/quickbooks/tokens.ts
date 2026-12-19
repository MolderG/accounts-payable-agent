import { eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import {
  quickbooksConnections,
  type QuickBooksConnection,
} from "../../db/schema";
import type { QuickBooksConfig } from "./config";
import { getConnection, getLatestConnection } from "./connection";
import { decryptToken, encryptToken, TOKEN_COLUMNS } from "./crypto";
import {
  InvalidGrantError,
  NeedsReconnectError,
  NotConnectedError,
} from "./errors";
import { refreshTokens } from "./oauth";

/** A token with this much time left or less is renewed before it is used (ADR-0004). */
export const RENEW_MARGIN_MS = 5 * 60 * 1000;

export type TokenDeps = {
  db: Db;
  config: QuickBooksConfig;
  fetch: typeof fetch;
  now: () => Date;
  /** How long to wait for Intuit. Defaults to 10 seconds. */
  timeoutMs?: number;
};

/** The times of a connection. No token is ever part of it. */
export type ConnectionTimes = {
  accessTokenExpiresAt: Date;
  refreshTokenExpiresAt: Date;
  refreshTokenHardExpiresAt: Date | null;
  updatedAt: Date;
};

export type RefreshReport = { before: ConnectionTimes; after: ConnectionTimes };

const timesOf = (row: QuickBooksConnection): ConnectionTimes => ({
  accessTokenExpiresAt: row.accessTokenExpiresAt,
  refreshTokenExpiresAt: row.refreshTokenExpiresAt,
  refreshTokenHardExpiresAt: row.refreshTokenHardExpiresAt,
  updatedAt: row.updatedAt,
});

// More than 5 minutes left: use it. 5 minutes or less: renew.
const isFresh = (row: QuickBooksConnection, now: Date) =>
  row.accessTokenExpiresAt.getTime() - now.getTime() > RENEW_MARGIN_MS;

const readAccessToken = (row: QuickBooksConnection, config: QuickBooksConfig) =>
  decryptToken(row.accessTokenEncrypted, config.encryptionKey, {
    realmId: row.realmId,
    column: TOKEN_COLUMNS.access,
  });

/**
 * The one way to get a QuickBooks access token. It returns the saved token while it has more
 * than 5 minutes left, and renews it first when it does not. Renewals run one at a time per
 * company (see `renew`).
 *
 * Throws `NotConnectedError` or `NeedsReconnectError` when the user has to connect, and
 * `QuickBooksUnavailableError` or `TokenRequestError` when the renewal failed and the next call
 * should try again.
 */
export async function getAccessToken(
  realmId: string,
  deps: TokenDeps,
): Promise<string> {
  // A first look without a lock, so the common case (a fresh token) never waits for one.
  const row = await getConnection(deps.db, realmId);
  if (!row) throw new NotConnectedError();
  if (row.status === "needs_reconnect") throw new NeedsReconnectError();
  if (isFresh(row, deps.now())) return readAccessToken(row, deps.config);

  const renewed = await renew(realmId, deps, { force: false });
  return renewed.accessToken;
}

/**
 * Renews the saved connection now, even when its access token is still fresh. This proves the
 * renewal works against the real Intuit (`pnpm quickbooks:refresh`). The report has times only.
 * Without a `realmId` it uses the connection that was made last.
 */
export async function forceRefresh(
  deps: TokenDeps,
  realmId?: string,
): Promise<RefreshReport> {
  const target = realmId ?? (await getLatestConnection(deps.db))?.realmId;
  if (!target) throw new NotConnectedError();

  const { report } = await renew(target, deps, { force: true });
  // A forced renewal never takes the "still fresh" shortcut, so the report is always there.
  if (!report) throw new Error("A forced renewal did not make a report.");
  return report;
}

type Outcome =
  | { kind: "not_connected" }
  | { kind: "needs_reconnect" }
  | { kind: "fresh"; accessToken: string }
  | { kind: "renewed"; accessToken: string; report: RefreshReport };

/**
 * Renews the tokens of one company, one renewal at a time (ADR-0004):
 *
 * 1. Open a transaction and lock the row with `SELECT ... FOR UPDATE`. Another process that
 *    wants to renew the same company waits here.
 * 2. Look at the row again. The process that held the lock may have renewed it already, and
 *    then this one uses that token and makes no call.
 * 3. Call Intuit with a timeout, and save the new access token and the refresh token Intuit
 *    sent back. Intuit changes the refresh token about every 24 hours and the old one stops
 *    working, so the value that comes back is always the one to save.
 *
 * If Intuit says `invalid_grant`, the status becomes `needs_reconnect` and that change is
 * committed. Any other failure rolls everything back: the row stays as it was.
 */
async function renew(
  realmId: string,
  deps: TokenDeps,
  options: { force: boolean },
): Promise<{ accessToken: string; report?: RefreshReport }> {
  const { db, config, now } = deps;

  const outcome = await db.transaction(async (tx): Promise<Outcome> => {
    const [row] = await tx
      .select()
      .from(quickbooksConnections)
      .where(eq(quickbooksConnections.realmId, realmId))
      .for("update");
    if (!row) return { kind: "not_connected" };
    if (row.status === "needs_reconnect") return { kind: "needs_reconnect" };

    if (!options.force && isFresh(row, now())) {
      return { kind: "fresh", accessToken: readAccessToken(row, config) };
    }

    const refreshToken = decryptToken(
      row.refreshTokenEncrypted,
      config.encryptionKey,
      {
        realmId,
        column: TOKEN_COLUMNS.refresh,
      },
    );

    let tokens;
    try {
      tokens = await refreshTokens(config, refreshToken, {
        fetch: deps.fetch,
        now,
        timeoutMs: deps.timeoutMs,
      });
    } catch (error) {
      if (!(error instanceof InvalidGrantError)) throw error; // rolls back: the row stays as it was
      await tx
        .update(quickbooksConnections)
        .set({ status: "needs_reconnect", updatedAt: now() })
        .where(eq(quickbooksConnections.id, row.id));
      return { kind: "needs_reconnect" }; // returns, so the status change is committed
    }

    const savedAt = now();
    const [updated] = await tx
      .update(quickbooksConnections)
      .set({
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
          {
            realmId,
            column: TOKEN_COLUMNS.refresh,
          },
        ),
        accessTokenExpiresAt: tokens.accessTokenExpiresAt,
        refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
        refreshTokenHardExpiresAt: tokens.refreshTokenHardExpiresAt,
        status: "connected",
        updatedAt: savedAt,
      })
      .where(eq(quickbooksConnections.id, row.id))
      .returning();

    return {
      kind: "renewed",
      accessToken: tokens.accessToken,
      report: { before: timesOf(row), after: timesOf(updated) },
    };
  });

  if (outcome.kind === "not_connected") throw new NotConnectedError();
  if (outcome.kind === "needs_reconnect") throw new NeedsReconnectError();
  return outcome;
}
