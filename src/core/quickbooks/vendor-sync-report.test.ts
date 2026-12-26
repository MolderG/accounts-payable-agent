import { describe, expect, it } from "vitest";
import { formatVendorSyncReport } from "./vendor-sync-report";
import type { VendorSyncReport } from "./vendors";

const report: VendorSyncReport = {
  quickbooksTotal: 26,
  read: 26,
  readActive: 25,
  readInactive: 1,
  inDatabase: 26,
  onlyInDatabase: 0,
  created: 0,
  changed: 0,
  unchanged: 26,
  saved: true,
};

describe("formatVendorSyncReport", () => {
  it("shows the three numbers and the new, changed and unchanged counts", () => {
    expect(formatVendorSyncReport(report)).toEqual([
      "QuickBooks says it has:   26",
      "Read from QuickBooks:     26 (25 active, 1 inactive)",
      "In the database:          26 (0 only in the database, kept)",
      "",
      "New:                      0",
      "Changed:                  0",
      "Unchanged:                26",
      "",
      "OK: QuickBooks, the read and the database all have 26 vendors.",
    ]);
  });

  it("says clearly when the total of QuickBooks and the number read differ", () => {
    const text = formatVendorSyncReport({
      ...report,
      quickbooksTotal: 27,
      saved: false,
    }).join("\n");

    expect(text).toContain(
      "MISMATCH: QuickBooks says it has 27 vendors, but 26 were read. Nothing was saved.",
    );
    expect(text).not.toContain("OK:");
  });

  it("explains rows that are only in the database", () => {
    const text = formatVendorSyncReport({
      ...report,
      inDatabase: 28,
      onlyInDatabase: 2,
    }).join("\n");

    expect(text).toContain("2 only in the database, kept");
    expect(text).toContain("also holds 2 that QuickBooks did not send");
  });
});
