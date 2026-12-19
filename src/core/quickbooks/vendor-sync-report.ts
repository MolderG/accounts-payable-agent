import { totalsMatch, type VendorSyncReport } from "./vendors";

// What `pnpm quickbooks:sync-vendors` prints. It holds counts only: no token, no company id and
// no supplier name. It lives here, away from the script, so it can be tested.

const pad = (label: string) => label.padEnd(26);

/** The lines of the report. The last line says whether the numbers agree. */
export function formatVendorSyncReport(report: VendorSyncReport): string[] {
  const lines = [
    `${pad("QuickBooks says it has:")}${report.quickbooksTotal}`,
    `${pad("Read from QuickBooks:")}${report.read} (${report.readActive} active, ${report.readInactive} inactive)`,
    `${pad("In the database:")}${report.inDatabase} (${report.onlyInDatabase} only in the database, kept)`,
    "",
    `${pad("New:")}${report.created}`,
    `${pad("Changed:")}${report.changed}`,
    `${pad("Unchanged:")}${report.unchanged}`,
    "",
  ];

  if (!totalsMatch(report)) {
    lines.push(
      `MISMATCH: QuickBooks says it has ${report.quickbooksTotal} vendors, but ${report.read} were read. Nothing was saved. Run the command again; if it repeats, the read is incomplete.`,
    );
  } else if (report.onlyInDatabase > 0) {
    lines.push(
      `OK: all ${report.read} vendors of QuickBooks are saved. The database also holds ${report.onlyInDatabase} that QuickBooks did not send.`,
    );
  } else {
    lines.push(
      `OK: QuickBooks, the read and the database all have ${report.read} vendors.`,
    );
  }
  return lines;
}
