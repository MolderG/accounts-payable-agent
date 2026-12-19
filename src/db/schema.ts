import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** The two states of a QuickBooks connection (ADR-0004). */
export const CONNECTION_STATUSES = ["connected", "needs_reconnect"] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

/**
 * One row per QuickBooks company (`realm_id`). The two token columns hold AES-256-GCM
 * ciphertext (`v1.<iv>.<tag>.<data>`), never the token itself. The company id, the times
 * and the status are not secrets, so they are stored in clear (ADR-0004).
 */
export const quickbooksConnections = pgTable(
  "quickbooks_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    realmId: text("realm_id").notNull().unique(),
    accessTokenEncrypted: text("access_token_encrypted").notNull(),
    refreshTokenEncrypted: text("refresh_token_encrypted").notNull(),
    accessTokenExpiresAt: timestamp("access_token_expires_at", {
      withTimezone: true,
    }).notNull(),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
      withTimezone: true,
    }).notNull(),
    // The 5-year limit. Intuit sends it only when the request asks for it, so it can be empty.
    refreshTokenHardExpiresAt: timestamp("refresh_token_hard_expires_at", {
      withTimezone: true,
    }),
    status: text("status")
      .$type<ConnectionStatus>()
      .notNull()
      .default("connected"),
    // When the user last completed the OAuth connect flow. A token renewal does not change it.
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "quickbooks_connections_status_check",
      sql`${table.status} in ('connected', 'needs_reconnect')`,
    ),
  ],
);

export type QuickBooksConnection = typeof quickbooksConnections.$inferSelect;
