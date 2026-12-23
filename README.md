# AP Invoice Agent

A portfolio project: an accounts payable agent. It reads supplier invoices (PDF), checks them against purchase orders and suppliers in QuickBooks Online, flags duplicates and amount mismatches, and prepares a Bill for a person to approve. Nothing is posted to QuickBooks without that approval.

> **The client is simulated.** Pinewell Mechanical Services is a fictional company. All invoices, suppliers and amounts are synthetic. No real client data is used.

The scope, the discovery notes and the architecture decisions are in [`docs/`](docs/).

## Prerequisites

- Node.js 26 (see `.node-version`)
- pnpm 11 (the exact version is in the `packageManager` field of `package.json`)
- Docker (for the local PostgreSQL and the secret scan)
- Optional: [gitleaks](https://github.com/gitleaks/gitleaks) 8.30.1, to run the secret scan without Docker

## Run it locally

```bash
cp .env.example .env     # then edit .env if you need to
docker compose up -d     # PostgreSQL 18 on 127.0.0.1:5432
pnpm install
pnpm db:migrate          # creates the tables in the local database
pnpm check               # format check, lint, types and tests
pnpm dev                 # http://localhost:3000
pnpm secrets             # gitleaks over the git history and the working tree
```

Notes:

- `.env` is ignored by git. Put your own OpenRouter key there (`OPENROUTER_API_KEY`), never in `.env.example`. The key is not needed yet. `.env` also holds the QuickBooks keys, so keep it readable only by you: `chmod 600 .env`.
- The password in `docker-compose.yml` and `.env.example` is for local use only. It protects nothing: the database port is bound to `127.0.0.1`.
- `pnpm check` needs the database from `docker compose up -d` with the migrations applied (`pnpm db:migrate`), because some tests use a real PostgreSQL. They only create and delete their own rows (company ids that start with `test-`), so a real QuickBooks connection in the same database is never touched.
- `pnpm build` makes a production build. It needs neither the database nor the QuickBooks variables.
- `pnpm db:generate` writes a new migration after you change `src/db/schema.ts`. `pnpm db:migrate` applies the migrations.
- `pnpm secrets` uses the `gitleaks` in your `PATH` if it is exactly the version pinned in `scripts/secrets.sh`. If not, it uses the pinned Docker image. With neither, it fails. CI always uses the Docker image. The output says which one ran.

## Connect the QuickBooks sandbox

The app talks to a QuickBooks Online **sandbox** company with OAuth 2.0 ([ADR-0004](docs/adr/0004-quickbooks-token-storage.md)). It stores the tokens encrypted in PostgreSQL and renews them on its own. Nothing is ever written to QuickBooks.

**Once, in the Intuit developer portal** (developer.intuit.com):

1. Create an app with the _QuickBooks Online Accounting_ permission.
2. Under **Development > Keys & OAuth**, copy the Client ID and the Client Secret. Use the Development keys, not the Production ones.
3. Under **Settings > Redirect URIs**, add exactly `http://localhost:3000/api/quickbooks/callback` (the Development section).

**In your local `.env`** (it is ignored by git; never put these values in the repository or in a chat):

```bash
QUICKBOOKS_CLIENT_ID=<Client ID>
QUICKBOOKS_CLIENT_SECRET=<Client Secret>
QUICKBOOKS_REDIRECT_URI=http://localhost:3000/api/quickbooks/callback
TOKEN_ENCRYPTION_KEY=<output of: openssl rand -base64 32>
```

**Then:**

```bash
docker compose up -d
pnpm db:migrate
pnpm dev                    # open http://localhost:3000 and select "Connect to QuickBooks"
pnpm quickbooks:refresh     # optional: forces one real token renewal and prints only times
```

On Intuit's page, sign in and pick the sandbox company. You come back to the home page and it shows **Connected**. If the connection stops working (revoked, or unused for 100 days), the page shows **Reconnect**.

Notes:

- The four variables are required only by the QuickBooks routes and `pnpm quickbooks:refresh`. The app, the build and the tests run without them.
- If you lose or change `TOKEN_ENCRYPTION_KEY`, the saved tokens cannot be read any more. Connect again: no business data is lost.
- The QuickBooks routes have no login yet (MOL-39). That is why `pnpm dev` and `pnpm start` listen only on `127.0.0.1`: nobody else on your network can reach the app. Open it at `http://localhost:3000`, which is also the address registered with Intuit.
- `pnpm quickbooks:refresh` runs the TypeScript file with `tsx` (a dev dependency) and reads `.env`. It prints only times, never a token.

## Notifying OpenBot from GitHub

The `openbot-notify` workflow tells OpenBot when the owner requests changes or comments on a pull request, and when a pull request is merged into `main`. It uses the repository secrets `OPENBOT_WEBHOOK_URL` and `OPENBOT_WEBHOOK_SECRET`, which only the repository owner stores (Settings > Secrets and variables > Actions). Without them the workflow only prints a warning and does not fail.
