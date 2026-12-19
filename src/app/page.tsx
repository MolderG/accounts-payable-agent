import { Button } from "@/components/ui/button";
import { QuickBooksConnection } from "@/components/quickbooks-connection";
import { loadConnectionView } from "@/core/quickbooks/connection";
import { NOTICE_PARAM, parseNotice } from "@/core/quickbooks/notice";
import { getDb } from "@/db/client";

// The connection is read from the database on every visit, so the page is never built ahead of
// time. That also keeps `pnpm build` independent of the database and of the QuickBooks variables.
export const dynamic = "force-dynamic";

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const notice = parseNotice((await searchParams)[NOTICE_PARAM]);
  const connection = await loadConnectionView(() => getDb().db);

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-6 p-4 sm:p-8">
      <div className="flex flex-col gap-2">
        <h1 className="text-3xl font-semibold tracking-tight">
          AP Invoice Agent
        </h1>
        <p className="text-muted-foreground">
          Reads supplier invoices, checks them against QuickBooks and prepares a
          Bill for a person to approve.
        </p>
      </div>
      <p role="note" className="rounded-lg border bg-muted p-4 text-sm">
        <strong>Simulated client.</strong> Pinewell Mechanical Services is
        fictional. Every invoice, supplier and amount in this project is
        synthetic.
      </p>
      <QuickBooksConnection view={connection} notice={notice} />
      <div>
        <Button disabled>Upload invoice (coming soon)</Button>
      </div>
    </main>
  );
}
