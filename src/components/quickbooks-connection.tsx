import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { ConnectionView } from "@/core/quickbooks/connection";
import type { NoticeCode } from "@/core/quickbooks/notice";

const CONNECT_PATH = "/api/quickbooks/connect";

// One fixed message for each code the callback can send. The page never shows text from the URL.
const NOTICES: Record<
  NoticeCode,
  { tone: "neutral" | "error"; title: string; message: string }
> = {
  connected: {
    tone: "neutral",
    title: "QuickBooks connected",
    message: "The connection was saved. The tokens are stored encrypted.",
  },
  denied: {
    tone: "neutral",
    title: "Connection cancelled",
    message:
      "You did not allow access in QuickBooks, so nothing was saved. Select Connect to try again.",
  },
  provider_error: {
    tone: "error",
    title: "QuickBooks could not complete the connection",
    message:
      "Intuit returned an error, so nothing was saved. Try again. If it repeats, check the keys and the permission of the app in the Intuit developer portal.",
  },
  invalid_state: {
    tone: "error",
    title: "The connection attempt could not be verified",
    message:
      "The link expired, was already used, or came from another browser. Nothing was saved. Select Connect to start again.",
  },
  invalid_request: {
    tone: "error",
    title: "The answer from QuickBooks was incomplete",
    message: "Nothing was saved. Select Connect to start again.",
  },
  exchange_failed: {
    tone: "error",
    title: "QuickBooks did not accept the authorization",
    message:
      "The authorization code expired or was already used. Nothing was saved. Select Connect to start again.",
  },
  unavailable: {
    tone: "error",
    title: "QuickBooks is not available right now",
    message:
      "The request timed out or Intuit had a problem. Nothing was saved. Try again in a few minutes.",
  },
  not_configured: {
    tone: "error",
    title: "QuickBooks is not set up on this computer",
    message:
      "Set QUICKBOOKS_CLIENT_ID, QUICKBOOKS_CLIENT_SECRET, QUICKBOOKS_REDIRECT_URI and TOKEN_ENCRYPTION_KEY in .env, then restart the app. The README has the steps.",
  },
  internal_error: {
    tone: "error",
    title: "The connection could not be saved",
    message:
      "QuickBooks accepted the connection, but saving it failed. Check that the database is running (docker compose up -d) and try again.",
  },
};

// UTC on purpose: the same text on every computer and in every test.
const formatTime = (date: Date) =>
  `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;

function ConnectButton({
  children,
  variant,
}: {
  children: string;
  variant?: "outline";
}) {
  // A real link that looks like a button: it leaves the page for the API route, so screen
  // readers should say "link". Base UI's Button with `render={<a />}` adds role="button" to the
  // <a>, which would be wrong here, so the shadcn button styles are applied to a plain <a>.
  return (
    <a href={CONNECT_PATH} className={buttonVariants({ variant })}>
      {children}
    </a>
  );
}

function Details({
  summary,
}: {
  summary: Extract<ConnectionView, { realmId: string }>;
}) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
      <dt className="text-muted-foreground">Company ID</dt>
      <dd className="font-mono break-all">{summary.realmId}</dd>
      <dt className="text-muted-foreground">Connected at</dt>
      <dd>{formatTime(summary.connectedAt)}</dd>
      <dt className="text-muted-foreground">Access expires</dt>
      <dd>{formatTime(summary.accessTokenExpiresAt)}</dd>
    </dl>
  );
}

export function QuickBooksConnection({
  view,
  notice,
}: {
  view: ConnectionView;
  notice?: NoticeCode;
}) {
  // The "connected" notice comes from the URL, which can be old: a bookmark, a reloaded tab or a
  // made-up link. It is only shown when the database says the connection is connected.
  const showNotice =
    notice !== undefined &&
    (notice !== "connected" || view.state === "connected");
  const message = showNotice ? NOTICES[notice] : undefined;

  return (
    <section
      aria-labelledby="quickbooks-heading"
      className="flex flex-col gap-4"
    >
      {message && (
        <Alert
          variant={message.tone === "error" ? "destructive" : "default"}
          role={message.tone === "error" ? "alert" : "status"}
        >
          <AlertTitle>{message.title}</AlertTitle>
          <AlertDescription>{message.message}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle
            id="quickbooks-heading"
            className="flex items-center gap-2"
          >
            QuickBooks
            {view.state === "not_connected" && (
              <Badge variant="secondary">Not connected</Badge>
            )}
            {view.state === "connected" && <Badge>Connected</Badge>}
            {view.state === "needs_reconnect" && (
              <Badge variant="destructive">Needs reconnect</Badge>
            )}
          </CardTitle>
          <CardDescription>
            {view.state === "not_connected" &&
              "Connect the QuickBooks sandbox company so the agent can look up suppliers and purchase orders."}
            {view.state === "connected" &&
              "The app can reach QuickBooks and renews the access by itself."}
            {view.state === "needs_reconnect" &&
              "QuickBooks stopped accepting the saved access. It was revoked, or it expired. Connect again to continue."}
            {view.state === "unavailable" &&
              "The connection status could not be read."}
          </CardDescription>
        </CardHeader>

        <CardContent className="flex flex-col gap-3">
          {view.state === "not_connected" && (
            <p>
              You sign in on Intuit&apos;s page and choose a sandbox company.
              The app asks for the QuickBooks accounting permission. Nothing is
              written to QuickBooks in this delivery.
            </p>
          )}
          {(view.state === "connected" || view.state === "needs_reconnect") && (
            <Details summary={view} />
          )}
          {view.state === "connected" && (
            <p className="text-muted-foreground">
              If it stops working, for example after the encryption key changed
              or after 100 days without use, connect again. You can also use it
              to switch to another sandbox company.
            </p>
          )}
          {view.state === "unavailable" && (
            <Alert variant="destructive" role="alert">
              <AlertTitle>Could not read the connection status</AlertTitle>
              <AlertDescription>
                Check that the database is running (docker compose up -d) and
                reload the page.
              </AlertDescription>
            </Alert>
          )}
        </CardContent>

        {view.state !== "unavailable" && (
          <CardFooter>
            {view.state === "connected" ? (
              // Always a way out, even while the page says Connected (see the test).
              <ConnectButton variant="outline">Connect again</ConnectButton>
            ) : (
              <ConnectButton>
                {view.state === "needs_reconnect"
                  ? "Reconnect to QuickBooks"
                  : "Connect to QuickBooks"}
              </ConnectButton>
            )}
          </CardFooter>
        )}
      </Card>
    </section>
  );
}
