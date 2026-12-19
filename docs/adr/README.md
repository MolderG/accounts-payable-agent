# Architecture Decision Records

Each significant technical decision is recorded here with its context, the alternatives considered and the reason for the choice. Henrique approves every ADR before code depends on it. Since 2026-12-19, an ADR for a hard-to-reverse decision comes in its own pull request, together with only the files that have no effect before it is accepted. Henrique's approval of that pull request accepts it.

| ADR | Title | Status | Date |
|-----|-------|--------|------|
| [0001](0001-base-stack.md) | Base stack: one Next.js app with shadcn/ui, PostgreSQL with Drizzle, Postgres in Docker | accepted | 2026-12-15 |
| 0002 | Agent design (MOL-16) | reserved | |
| 0003 | Hosting for the app and the database (MOL-32) | reserved | |
| [0004](0004-quickbooks-token-storage.md) | QuickBooks tokens: encrypted by the app in PostgreSQL, renewed on demand under a row lock | accepted | 2026-12-19 |
| [0005](0005-preview-deployments.md) | Preview deployments on Vercel, behind a Vercel login, with production closed until Entrega 3 | accepted on merge | 2026-12-19 |

Use [template.md](template.md) for a new ADR.
