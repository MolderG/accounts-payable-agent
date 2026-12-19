import { getQuickBooksConfig } from "@/core/quickbooks/config";
import { createConnectHandler } from "@/core/quickbooks/handlers";

// Node runtime (not edge): the handlers use node:crypto and the pg driver.
export const runtime = "nodejs";
// Always run on request. The state is new every time and nothing here may be cached.
export const dynamic = "force-dynamic";

// The logic lives in src/core/quickbooks/handlers.ts. This file only plugs in the real config.
export const GET = createConnectHandler({ getConfig: getQuickBooksConfig });
