# AP Invoice Agent

A portfolio project: an accounts payable agent. It reads supplier invoices (PDF), checks them against purchase orders and suppliers in QuickBooks Online, flags duplicates and amount mismatches, and prepares a Bill for a person to approve. Nothing is posted to QuickBooks without that approval.

> **The client is simulated.** Pinewell Mechanical Services is a fictional company. All invoices, suppliers and amounts are synthetic. No real client data is used.

The scope, the discovery notes and the architecture decisions are in [`docs/`](docs/).

## Prerequisites

- Node.js 26 (see `.node-version`)
- pnpm 11 (the exact version is in the `packageManager` field of `package.json`)
- Docker (for the local PostgreSQL and the secret scan)

## Run it locally

```bash
cp .env.example .env     # then edit .env if you need to
docker compose up -d     # PostgreSQL 18 on 127.0.0.1:5432
pnpm install
pnpm check               # format check, lint, types and tests
pnpm dev                 # http://localhost:3000
pnpm secrets             # gitleaks over the git history and the working tree
```

Notes:

- `.env` is ignored by git. Put your own OpenRouter key there (`OPENROUTER_API_KEY`), never in `.env.example`. The key is not needed yet.
- The password in `docker-compose.yml` and `.env.example` is for local use only. It protects nothing: the database port is bound to `127.0.0.1`.
- `pnpm check` needs the database from `docker compose up -d`, because one test connects to a real PostgreSQL.
- `pnpm build` makes a production build. `pnpm db:generate` and `pnpm db:migrate` are the Drizzle commands. There are no tables yet.
