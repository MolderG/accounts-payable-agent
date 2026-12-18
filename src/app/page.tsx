import { Button } from "@/components/ui/button";

export default function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-6 p-8">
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
      <div>
        <Button disabled>Upload invoice (coming soon)</Button>
      </div>
    </main>
  );
}
