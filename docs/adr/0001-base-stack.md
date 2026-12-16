# ADR-0001: Base stack: one Next.js app with shadcn/ui, PostgreSQL with Drizzle, Postgres in Docker

**Date**: 2026-12-15
**Status**: accepted (approved by Henrique on 2026-12-16)
**Deciders**: Henrique (approves), Vini (Tech Lead agent, drafted)
**Issue**: MOL-6

## Context

- The project plan fixes the languages: TypeScript on Node.js for the app, PostgreSQL, and Python only for the evals in `evals/`. The AI provider is fixed too: OpenRouter, with the model in `OPENROUTER_MODEL`.
- The app needs a few screens (upload, queue, invoice detail with approve and reject), an OAuth redirect and callback, a webhook endpoint that checks a signature over the raw request body, a PDF upload, and AI calls that can take tens of seconds.
- One person reviews every PR in 6 to 10 hours a week and must be able to explain each line in an interview. Fewer moving parts matter more than flexibility.
- Henrique's production background is TypeScript, Node.js, React, PostgreSQL and Vercel. The plan names Vercel for the public app, but hosting is decided in ADR-0003.
- Henrique's standing rule for every project (2026-12-16): the front end is React with TypeScript and uses shadcn/ui as the component library.
- Entrega 1 needs tests in CI that run the same way as on a laptop, including idempotency tests that depend on real database constraints.

## Decision

1. **One Next.js app** (App Router, Node.js runtime) serves the screens and the HTTP endpoints: OAuth callback, webhooks and upload. Next.js stays at the edges. Business logic lives in plain TypeScript modules under `src/core/` that do not import Next.js and are tested directly.
2. **Drizzle ORM with the `pg` driver** for database access. **drizzle-kit** generates migrations as plain SQL files that are committed and reviewed in each PR.
3. **PostgreSQL 18 in Docker Compose** for local work, with the same image as a service container in GitHub Actions. Tests run against a real database, not mocks.
4. **Front end in React with TypeScript, with shadcn/ui components** on Tailwind CSS. The shadcn CLI copies each component into `src/components/ui/`, where it is committed and reviewed like our own code. Only the components a screen uses are added. This follows Henrique's standing rule, so no alternatives were compared.

Tooling that follows from this, with no separate decision: Node.js 26 LTS, pnpm, Vitest, ESLint, Prettier, Tailwind CSS, and Zod for environment variables and AI output. Exact versions are pinned in MOL-7.

## Alternatives Considered

### Web framework

**Fastify API + React single-page app (Vite)**
- **Pros**: a plain long-running server with no framework conventions; background work in the same process is easy.
- **Cons**: two apps and two builds; sessions and CORS between them; more glue code for four screens.
- **Why not**: more code to own for the same result.

**Hono with server-rendered JSX**
- **Pros**: very small and explicit; runs on Node.js and on most hosts.
- **Cons**: the interactive screens (PDF next to the extracted fields, approve and reject) need hand-written client code; less common in job descriptions.
- **Why not**: the extra UI work costs more than the framework saves.

### Database access and migrations

**Prisma**
- **Pros**: mature, good tooling, Prisma Migrate.
- **Cons**: its own schema language and a generated client step; queries hide the SQL.
- **Why not**: SQL visibility matters here. Idempotency and duplicate checks are explained in interviews through constraints and queries.

**Kysely + node-pg-migrate (hand-written SQL migrations)**
- **Pros**: SQL-first, typed queries, migrations are pure SQL.
- **Cons**: table types need a separate generator or hand-written types; two libraries to wire together.
- **Why not**: Drizzle gives schema, types and SQL migrations in one tool.

### Local and test database

**PostgreSQL installed with Homebrew**
- **Pros**: no Docker.
- **Cons**: version and settings differ from CI; harder for anyone who clones the repository.
- **Why not**: local and CI must match.

**PGlite (PostgreSQL compiled to WebAssembly, in-process) for tests**
- **Pros**: fast tests, no container.
- **Cons**: not the same server that runs in production; concurrency and extensions behave differently.
- **Why not**: the idempotency tests are exactly the ones that must run on a real server.

## Consequences

### Positive
- One app, one deploy, one test command.
- Webhook and OAuth handlers use the standard `Request` and `Response` objects, so reading the raw body for the signature check is simple.
- Business logic in `src/core/` is free of the framework: easy to test, easy to explain, and reusable in Project 3, as the plan's reusable kit expects.
- Every schema change is a SQL file reviewed in a PR.

### Negative
- Next.js brings concepts to learn and explain: server components, server actions, caching. Mitigation: use a small subset. Route handlers for endpoints, server components for reading, server actions for approve and reject. Node.js runtime only, no edge runtime.
- Drizzle is still below version 1.0 (0.45 on 2026-12-15), so updates can break things. Mitigation: pin versions. Migrations are plain SQL, so leaving Drizzle does not touch the database.
- Docker is required to run the tests locally.
- shadcn/ui components live in the repository, so their code is ours to review and update. Mitigation: add a component only when a screen needs it and keep local edits to them small.

### Risks
- **Long work inside a request.** Agent runs and webhook processing can outlast a serverless request limit. Mitigation: the webhook handler verifies the signature, stores the event and returns at once. Invoice processing is a job row in PostgreSQL. Where jobs run is decided in ADR-0002 (agent) and ADR-0003 (hosting). Host time limits are checked there, not assumed here.
- **Very new major versions.** TypeScript 7 is the latest release on npm on 2026-12-15, and other tools have recent major versions. Mitigation: MOL-7 picks the newest versions that work together, not simply the latest of each.

## Folder layout (for MOL-7)

```
src/
  app/          Next.js screens and route handlers (thin)
  components/
    ui/         shadcn/ui components (added with the shadcn CLI, committed)
  core/         business logic, no Next.js imports
  db/           Drizzle schema and database client
drizzle/        generated SQL migrations (committed)
docs/           brief, discovery, scope, ADRs
evals/          Python evals (Entrega 2 and 3)
components.json shadcn/ui settings
docker-compose.yml
```
