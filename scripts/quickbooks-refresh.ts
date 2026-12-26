// `pnpm quickbooks:refresh`: renews the saved QuickBooks connection once, right now, even if the
// access token is still valid. It proves that the renewal works against the real Intuit.
//
// It prints times only. It never prints a token, the client secret or the key.
import { getQuickBooksConfig } from "@/core/quickbooks/config";
import {
  describeCommandError,
  formatTimes,
} from "@/core/quickbooks/refresh-report";
import { forceRefresh } from "@/core/quickbooks/tokens";
import { getDb, type Database } from "@/db/client";

// An async function, not a top-level `await`: tsx runs a .ts file in a package without
// "type": "module" as CommonJS, and CommonJS has no top-level await.
async function main() {
  let database: Database | undefined;
  try {
    // Inside the try, so a missing DATABASE_URL shows the friendly message, not a stack trace.
    database = getDb();
    const report = await forceRefresh({
      db: database.db,
      config: getQuickBooksConfig(),
      fetch,
      now: () => new Date(),
    });
    for (const line of [
      ...formatTimes("Before:", report.before),
      ...formatTimes("After:", report.after),
    ]) {
      console.log(line);
    }
    console.log("Renewed. The new tokens were saved encrypted.");
  } catch (error) {
    console.error(`Not renewed. ${describeCommandError(error)}`);
    process.exitCode = 1;
  } finally {
    await database?.close();
  }
}

void main();
