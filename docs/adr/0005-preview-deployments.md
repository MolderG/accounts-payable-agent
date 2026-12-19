# ADR-0005: Preview deployments on Vercel, behind a Vercel login, with production closed until Entrega 3

**Date**: 2026-12-19
**Status**: accepted on merge (Henrique accepts it by approving its pull request)
**Deciders**: Henrique (approves), Vini (Tech Lead agent, drafted)
**Issue**: MOL-41

## Context

- Henrique reviews every change only through pull requests. He wants each pull request to carry a link where he can open the app, instead of running it locally.
- Hosting for production and the database is a separate, later decision (ADR-0003, MOL-32, for Entrega 3). This ADR covers only preview links.
- The app is one Next.js 16 project. It builds with Node.js 26 and pnpm 11.6.0 (`packageManager` in `package.json`).
- The app has no login until MOL-39, and the QuickBooks routes start an OAuth flow. **Nothing may be public before MOL-39.**
- The repository is public and personal (`MolderG`). It holds the `OPENBOT_*` secrets, and a ruleset protects `main`.
- Henrique already has a Vercel account (Hobby plan), connected to OpenBot, with no project for this repository.
- Facts checked in Vercel's documentation on 2026-12-19 (sources below):
  - Vercel for GitHub deploys every push, and the preview URLs "will be provided through a comment on each pull request".
  - Vercel Authentication "is available on all plans". New projects start with Standard Protection, unless the team changed the default. Standard Protection protects everything except production domains.
  - The "All Deployments" scope "protects all URLs, including production domains", and "is available on all plans".
  - "The first deployment of a new project is always a production deployment". This holds even when it comes from a branch that is not the production branch, and a failed first deployment still counts.
  - Node.js 26.x is the default version for builds and functions, with 24.x and 22.x also supported.
  - `git.deploymentEnabled` in `vercel.json` stops chosen branches from deploying on commits.
  - `packageManager` pins the pnpm version only when the `ENABLE_EXPERIMENTAL_COREPACK` environment variable is set to `1`.

## Decision

1. **Vercel builds a preview for each pull request branch** through Vercel for GitHub, and the pull request gets a comment with the link. The Vercel project lives in Henrique's account, on the Hobby plan.
2. **Every deployment needs a Vercel login.** The project uses Vercel Authentication with the **All Deployments** scope, not the default Standard Protection. This also covers production, because the first deployment of a new project is always production, even when it comes from a pull request branch.
   - **Order of setup:**
     1. Create the project through the Vercel API or CLI, without a Git repository, with All Deployments set in the same step. Never use the dashboard's import flow, or a tool that creates the project from the repository and deploys it. Both make a first deployment, which is production, under the default protection.
     2. Read the settings back: `deploymentType` is `all`, Git Fork Protection is on, and there is no bypass secret. Check that the project has no deployments.
     3. Only then connect the repository, with `vercel git connect` or in Settings > Git.
   - **Nothing opens a deployment without a login before MOL-39:** no Shareable Link, no Protection Bypass for Automation secret, no OPTIONS allowlist and no protection exception.
   - **Fork pull requests:** Git Fork Protection stays on (the default). A fork pull request builds only after Henrique authorizes it, and only after reading the whole diff. Read `package.json`, `vercel.json`, `next.config.*`, the lockfile and `.npmrc` with special care.
   - **Check while logged out, twice:**
     - after the first build, which is a production deployment: the production domain asks for a Vercel login;
     - after the next deployment, the first real preview: the preview URL asks for it too.
3. **Production stays closed until Entrega 3.** `vercel.json` sets `git.deploymentEnabled` to `{"main": false}`, so pushes and merges to `main` do not deploy.
   - `vercel.json` does not stop the first deployment, Redeploy or Promote in the dashboard, deploy hooks, the CLI or the API, or a change of the production branch. The All Deployments scope keeps all of those behind the login.
   - Production is decided in ADR-0003.
4. **No secrets and no database in previews.**
   - The project gets no environment variables except build settings: no `DATABASE_URL`, no QuickBooks keys, no `TOKEN_ENCRYPTION_KEY` and no OpenRouter key.
   - The home page shows its "database unavailable" state, and the QuickBooks routes answer that QuickBooks is not configured.
   - Connecting QuickBooks does not work in a preview, because Intuit only accepts the exact redirect URIs registered for the app. QuickBooks stays on `localhost`.
5. **The same toolchain as CI:**
   - Node.js 26.x, set in the project settings.
   - pnpm 11.6.0, through `ENABLE_EXPERIMENTAL_COREPACK=1` and the `packageManager` field.
   - If the build image cannot use Corepack with Node.js 26, the install command in `vercel.json` pins `pnpm@11.6.0` instead. This is checked on the first build.
6. **The Vercel GitHub app gets access only to this repository** ("Only select repositories"). It is never added to the bypass list of the `main` ruleset.

`vercel.json` comes in the same pull request as this ADR. It has no effect until the Vercel project exists.

## Alternatives Considered

### Deploy from GitHub Actions with the Vercel CLI, without the Vercel GitHub app
- **Pros**: no third-party GitHub app with write access to the repository.
- **Cons**: a `VERCEL_TOKEN` among the repository secrets, with access to the whole Vercel account. It also means more workflow code, and posting the preview link to the pull request ourselves.
- **Why not**: an account-wide token in the repository is a bigger exposure than an app limited to one repository, and it is more code to own.

### Netlify or Cloudflare previews
- **Pros**: free preview deployments too.
- **Cons**: Next.js 16 runs there through adapters that follow new Next.js releases with a delay. It means a new account.
- **Why not**: Vercel runs Next.js natively, and Henrique already has an account connected.

### Screenshots or build artifacts from GitHub Actions, with no hosting
- **Pros**: no external service.
- **Cons**: no clickable app, and more CI code to own.
- **Why not**: it does not give Henrique a link to open.

### Previews with a database (one Neon branch per pull request)
- **Pros**: screens with real (synthetic) data.
- **Cons**: it needs the database host that ADR-0003 has not chosen yet, and secrets in previews.
- **Why not now**: revisit in ADR-0003, when the invoice screens arrive (Entrega 2).

### Standard Protection (the default) with `vercel.json` alone
- **Pros**: no change from the defaults.
- **Cons**: the production domain stays public. The first deployment of the project, and any manual redeploy or promotion, would serve the app without a login.
- **Why not**: it breaks the rule that nothing is public before MOL-39.

## Consequences

### Positive
- Every pull request gets a link to the running app at no cost.
- Every URL of the project, production included, needs Henrique's Vercel login.
- No secret leaves Henrique's machine and the GitHub secrets.

### Negative
- Until a database exists for previews, they show only the screens and the "database unavailable" state.
- Vercel adds its own status to each pull request. It is not a required check, so it never blocks a merge.
- The Hobby plan builds one deployment at a time and limits how many deployments run per day. It also cannot connect a repository owned by a Git organization, which matters if the repository moves in ADR-0003.
- **The Vercel GitHub app asks for write access** (including Administration, Contents and Workflows). Any app with that access could add a workflow that reads the repository secrets. Mitigations: the app is installed only on this repository (Decision 6), and it stays outside the ruleset bypass list.

### Risks
- **The build differs from CI** (pnpm 11 or Node.js 26 on Vercel's image). Mitigation: the first preview build is checked, with the pinned install command as the fallback.
- **Protection changed by mistake.** Mitigation:
  - the settings are read back after setup, and checked logged out after the first two deployments;
  - `vercel.json` is reviewed in pull requests;
  - MOL-39 comes before any public deployment.
- **Hobby plan terms.** The pages read for this ADR do not mention commercial use. This is a personal portfolio project with a fictional client. Check Vercel's Terms of Service in ADR-0003, before production.

## Sources

Checked on 2026-12-19:
- [Deployment Protection](https://vercel.com/docs/deployment-protection)
- [Vercel Authentication](https://vercel.com/docs/deployment-protection/methods-to-protect-deployments/vercel-authentication)
- [Environments (first deployment)](https://vercel.com/docs/deployments/environments)
- [Vercel for GitHub](https://vercel.com/docs/git/vercel-for-github)
- [Node.js versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions)
- [Git configuration (`git.deploymentEnabled`)](https://vercel.com/docs/project-configuration/git-configuration)
- [Configure a build (Corepack)](https://vercel.com/docs/builds/configure-a-build)
- [Hobby plan](https://vercel.com/docs/plans/hobby)
- [Limits](https://vercel.com/docs/limits)
