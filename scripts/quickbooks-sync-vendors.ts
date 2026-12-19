// `pnpm quickbooks:sync-vendors`: copies the vendors (suppliers) of the connected QuickBooks
// sandbox company, active and inactive, into PostgreSQL. Run it again and nothing is duplicated.
//
// It only reads from QuickBooks (GET). It prints counts only: never a token, the client secret,
// the key or the company id.
import { getQuickBooksConfig } from "@/core/quickbooks/config";
import { getLatestConnection } from "@/core/quickbooks/connection";
import { NotConnectedError } from "@/core/quickbooks/errors";
import { describeCommandError } from "@/core/quickbooks/refresh-report";
import { formatVendorSyncReport } from "@/core/quickbooks/vendor-sync-report";
import { syncVendors, totalsMatch } from "@/core/quickbooks/vendors";
import { getDb, type Database } from "@/db/client";

// An async function, not a top-level `await`: tsx runs a .ts file in a package without
// "type": "module" as CommonJS, and CommonJS has no top-level await.
async function main() {
  let database: Database | undefined;
  try {
    // Inside the try, so a missing DATABASE_URL shows the friendly message, not a stack trace.
    database = getDb();
    const connection = await getLatestConnection(database.db);
    if (!connection) throw new NotConnectedError();

    const report = await syncVendors(
      {
        db: database.db,
        config: getQuickBooksConfig(),
        fetch,
        now: () => new Date(),
      },
      connection.realmId,
    );
    for (const line of formatVendorSyncReport(report)) console.log(line);
    if (!totalsMatch(report)) process.exitCode = 1;
  } catch (error) {
    console.error(`Vendors not synced. ${describeCommandError(error)}`);
    process.exitCode = 1;
  } finally {
    await database?.close();
  }
}

void main();
