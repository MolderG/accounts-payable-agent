import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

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

/**
 * A copy of the suppliers (Vendor) of one QuickBooks company (MOL-9). QuickBooks stays the
 * source of truth: this table only holds what the agent needs to match an invoice to a supplier.
 *
 * The columns are a closed list on purpose. A QuickBooks Vendor also carries tax ID, account
 * number and bank details, and docs/scope.md section 11 forbids storing them. The raw JSON is
 * never kept either.
 *
 * `realm_id` has no foreign key to `quickbooks_connections`: a disconnected company keeps its
 * copy, and nothing here is deleted when a connection changes.
 */
export const vendors = pgTable(
  "vendors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    realmId: text("realm_id").notNull(),
    // The Vendor `Id` in QuickBooks. It is text there, so it is text here.
    quickbooksId: text("quickbooks_id").notNull(),
    // QuickBooks changes it on every update of the Vendor. A different value means "changed".
    syncToken: text("sync_token").notNull(),
    displayName: text("display_name").notNull(),
    companyName: text("company_name"),
    email: text("email"),
    // An inactive Vendor is kept: invoices can still arrive from one.
    active: boolean("active").notNull(),
    quickbooksUpdatedAt: timestamp("quickbooks_updated_at", {
      withTimezone: true,
    }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  // The database, not the code, guarantees there is one row per Vendor and company.
  (table) => [
    uniqueIndex("vendors_realm_id_quickbooks_id_idx").on(
      table.realmId,
      table.quickbooksId,
    ),
  ],
);

export type VendorRow = typeof vendors.$inferSelect;
