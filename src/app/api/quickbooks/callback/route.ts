import { getQuickBooksConfig } from "@/core/quickbooks/config";
import { createCallbackHandler } from "@/core/quickbooks/handlers";
import { getDb } from "@/db/client";

// Node runtime (not edge): the handlers use node:crypto and the pg driver.
export const runtime = "nodejs";
// Always run on request. The code and the state are single use and nothing here may be cached.
export const dynamic = "force-dynamic";

// The logic lives in src/core/quickbooks/handlers.ts. This file only plugs in the real config,
// database, network and clock.
export const GET = createCallbackHandler({
  getConfig: getQuickBooksConfig,
  getDb: () => getDb().db,
  fetch: (input, init) => fetch(input, init),
  now: () => new Date(),
});
