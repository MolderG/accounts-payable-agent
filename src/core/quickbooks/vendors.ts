import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { vendors } from "../../db/schema";
import { countVendors, fetchVendors } from "./api";
import { QuickBooksResponseError } from "./errors";
import { getAccessToken, type TokenDeps } from "./tokens";

// Copies the suppliers (Vendor) of one QuickBooks company into PostgreSQL (MOL-9).
//
// Read everything first, write after. All the pages and the count come from Intuit before the
// transaction opens. If a read fails nothing is written, and no database connection waits for
// Intuit, so the pool of 10 connections does not need to change.

/**
 * The closed list of fields that are kept. A QuickBooks Vendor also holds tax ID, account
 * number, bank details, addresses and phone numbers: docs/scope.md section 11 forbids storing
 * them. zod drops every key that is not listed here, and the raw JSON is never saved.
 */
const vendorSchema = z.object({
  Id: z.string().min(1),
  SyncToken: z.string().min(1),
  DisplayName: z.string().min(1),
  CompanyName: z.string().nullish(),
  PrimaryEmailAddr: z.object({ Address: z.string().nullish() }).nullish(),
  Active: z.boolean(),
  MetaData: z.object({ LastUpdatedTime: z.iso.datetime({ offset: true }) }),
});

export type VendorRecord = {
  quickbooksId: string;
  syncToken: string;
  displayName: string;
  companyName: string | null;
  email: string | null;
  active: boolean;
  quickbooksUpdatedAt: Date;
};

const blankToNull = (value: string | null | undefined) => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

/**
 * Checks the vendors of an Intuit answer and keeps the listed fields only. One vendor in a
 * format the app does not know fails the whole read, with fixed text: a copy that silently
 * skips suppliers is worse than no copy.
 */
export function mapVendors(items: readonly unknown[]): VendorRecord[] {
  const seen = new Set<string>();
  return items.map((item) => {
    const parsed = vendorSchema.safeParse(item);
    if (!parsed.success) {
      throw new QuickBooksResponseError(
        "Intuit sent a vendor in an unexpected format.",
      );
    }
    const v = parsed.data;
    // The same vendor twice can happen when data changes while the pages are read. It also
    // would make one INSERT touch a row twice, so it is stopped here.
    if (seen.has(v.Id)) {
      throw new QuickBooksResponseError(
        "Intuit sent the same vendor more than once. Run the command again.",
      );
    }
    seen.add(v.Id);
    return {
      quickbooksId: v.Id,
      syncToken: v.SyncToken,
      displayName: v.DisplayName,
      companyName: blankToNull(v.CompanyName),
      email: blankToNull(v.PrimaryEmailAddr?.Address),
      active: v.Active,
      quickbooksUpdatedAt: new Date(v.MetaData.LastUpdatedTime),
    };
  });
}

/** Only counts: the report never holds a token, a company id or a supplier. */
export type VendorSyncReport = {
  /** What QuickBooks says it has (`totalCount`), active and inactive. */
  quickbooksTotal: number;
  /** How many vendors were read from QuickBooks. */
  read: number;
  readActive: number;
  readInactive: number;
  /** How many rows the database holds for this company after the sync. */
  inDatabase: number;
  /** Rows that are in the database but did not come from QuickBooks. They are kept. */
  onlyInDatabase: number;
  created: number;
  changed: number;
  unchanged: number;
  /** False when the total of QuickBooks and the number read differ. Then nothing is written. */
  saved: boolean;
};

export const totalsMatch = (report: VendorSyncReport) =>
  report.quickbooksTotal === report.read;

// 8 columns per row: 1000 rows stay far below the 65535 parameters of one statement.
const WRITE_CHUNK = 1000;

/**
 * Copies all vendors of a company, active and inactive, into the `vendors` table. Running it
 * again never duplicates: the unique index on (realm_id, quickbooks_id) is what guarantees it,
 * and the write is an upsert on that index. Only new vendors and vendors with a different
 * `SyncToken` are written. Nothing is ever deleted.
 */
export async function syncVendors(
  deps: TokenDeps,
  realmId: string,
): Promise<VendorSyncReport> {
  // 1. Everything from Intuit. Nothing is written yet.
  const accessToken = await getAccessToken(realmId, deps);
  const api = {
    realmId,
    accessToken,
    fetch: deps.fetch,
    timeoutMs: deps.timeoutMs,
  };
  const quickbooksTotal = await countVendors(api);
  const records = mapVendors(await fetchVendors(api));

  const read = records.length;
  const readActive = records.filter((record) => record.active).length;
  const base = {
    quickbooksTotal,
    read,
    readActive,
    readInactive: read - readActive,
  };

  // 2. One transaction for the whole write. If it fails, nothing is saved.
  return deps.db.transaction(async (tx) => {
    const existing = new Map(
      (
        await tx
          .select({
            quickbooksId: vendors.quickbooksId,
            syncToken: vendors.syncToken,
          })
          .from(vendors)
          .where(eq(vendors.realmId, realmId))
      ).map((row) => [row.quickbooksId, row.syncToken]),
    );

    const readIds = new Set(records.map((record) => record.quickbooksId));
    const onlyInDatabase = [...existing.keys()].filter(
      (id) => !readIds.has(id),
    ).length;

    // The count of QuickBooks and the number read must agree. If they do not, the read may be
    // incomplete, so the copy is left as it was and the command says so.
    if (quickbooksTotal !== read) {
      return {
        ...base,
        inDatabase: existing.size,
        onlyInDatabase,
        created: 0,
        changed: 0,
        unchanged: 0,
        saved: false,
      };
    }

    const created = records.filter((r) => !existing.has(r.quickbooksId));
    const changed = records.filter((r) => {
      const known = existing.get(r.quickbooksId);
      return known !== undefined && known !== r.syncToken;
    });
    const toWrite = [...created, ...changed];
    const writtenAt = deps.now();

    for (let i = 0; i < toWrite.length; i += WRITE_CHUNK) {
      await tx
        .insert(vendors)
        .values(
          toWrite.slice(i, i + WRITE_CHUNK).map((record) => ({
            ...record,
            realmId,
            createdAt: writtenAt,
            updatedAt: writtenAt,
          })),
        )
        .onConflictDoUpdate({
          target: [vendors.realmId, vendors.quickbooksId],
          set: {
            syncToken: sql`excluded.sync_token`,
            displayName: sql`excluded.display_name`,
            companyName: sql`excluded.company_name`,
            email: sql`excluded.email`,
            active: sql`excluded.active`,
            quickbooksUpdatedAt: sql`excluded.quickbooks_updated_at`,
            updatedAt: sql`excluded.updated_at`,
          },
        });
    }

    const [{ total }] = await tx
      .select({ total: sql<number>`count(*)::int` })
      .from(vendors)
      .where(eq(vendors.realmId, realmId));

    return {
      ...base,
      inDatabase: total,
      onlyInDatabase,
      created: created.length,
      changed: changed.length,
      unchanged: read - toWrite.length,
      saved: true,
    };
  });
}
