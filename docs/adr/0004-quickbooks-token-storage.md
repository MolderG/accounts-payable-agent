# ADR-0004: QuickBooks tokens: encrypted by the app in PostgreSQL, renewed on demand under a row lock

**Date**: 2026-12-19
**Status**: accepted (approved by Henrique on 2026-12-19)
**Deciders**: Henrique (approves), Vini (Tech Lead agent, drafted)
**Issue**: MOL-8

ADR-0002 (agent design, MOL-16) and ADR-0003 (hosting, MOL-32) are reserved, so this decision takes the next free number.

## Context

- MOL-8 connects the app to the QuickBooks Online sandbox with OAuth 2.0. The tokens give access to a company's books.
- Scope section 11: the tokens live only in environment variables or encrypted storage, never in the repository. CA-1.1: when the access token expires, the app renews it without user action.
- Intuit's rules, checked in Intuit's documentation on 2026-12-18 (sources below):
  - The access token lasts 1 hour.
  - The refresh token lasts 100 days, and each use restarts the count. The hard limit is 5 years.
  - Intuit changes the refresh token value about every 24 hours, and the old value then stops working. The app must always store the latest value it receives.
  - Exchange one token at a time. A second exchange running at the same time gets `invalid_grant`, and Intuit may revoke the tokens.
- The tokens change while the app runs, so environment variables cannot hold them. They must live in the database.
- Entrega 1 has one sandbox company. Hosting is still open (ADR-0003). Several processes can use the database at once: the Next.js dev server, the tests, and later several serverless instances.

## Decision

1. **Storage.** One row per QuickBooks company (`realmId`) in the table `quickbooks_connections`. The app encrypts the access token and the refresh token before they reach the database:
   - Cipher: AES-256-GCM from `node:crypto`. No extra library.
   - Key: `TOKEN_ENCRYPTION_KEY`, 32 random bytes in base64, only in environment variables.
   - Each value gets a new random 12-byte IV and is stored as `v1.<iv>.<auth tag>.<ciphertext>` (base64url). The `v1` prefix leaves room for a later key change.
   - The `realmId` and the column name are bound as additional authenticated data. A value copied to another row or column fails to decrypt.
   - A wrong key or changed data raises an error. The app never falls back to a value it could not verify.
   - The `realmId`, the expiry times and the status are stored in clear. They are not secrets.
2. **Renewal on demand.** Every QuickBooks call gets its token from one function, `getAccessToken(realmId)`:
   - If the access token has more than 5 minutes left, use it.
   - Otherwise, in one transaction: lock the row with `SELECT ... FOR UPDATE`, check the expiry again (another process may have renewed it while this one waited), call Intuit's token endpoint with a timeout, save the new access token, the refresh token that Intuit returned and the expiry times, and commit.
   - Always save the returned refresh token, even when it looks unchanged.
3. **Failures.**
   - `invalid_grant` from Intuit: the status becomes `needs_reconnect`, the stored tokens are not used again, and the home page offers Reconnect.
   - Network errors, timeouts and Intuit server errors: the call fails, the row stays as it was, and the next call tries again. If Intuit had already renewed before the failure, the stored refresh token no longer works, and the next call ends in `needs_reconnect` (see Risks).
   - Other refusals from Intuit, such as `invalid_client` (a wrong client ID or secret in the app's settings): the call fails and the row stays as it was. The stored tokens may still be good, so only `invalid_grant` marks the connection for a reconnect.
   - A changed or lost `TOKEN_ENCRYPTION_KEY`: decryption fails at the next use, with an error that points to the key. Until then the row still says `connected`, so the home page always offers "Connect again", which replaces the connection.
4. **No background renewal in Entrega 1.** A connection left unused for 100 days needs a reconnect. The runbook covers this case (CA-3.5).

## Alternatives Considered

### Where the tokens are encrypted

**pgcrypto (encryption inside PostgreSQL)**
- **Pros**: no encryption code in the app.
- **Cons**: the key travels to the database in every query, where it can show up in query logs and `pg_stat_activity`. The extension must be available at the host chosen in ADR-0003.
- **Why not**: the database should never see the key or an open token.

**Plain text in the database, relying on the host's disk encryption**
- **Pros**: the simplest option.
- **Cons**: anyone with a dump, a backup or read access to the table can use the tokens.
- **Why not**: it does not meet scope section 11.

**A cloud key service (KMS) or secrets manager**
- **Pros**: the key never sits in the app's environment. Rotation and audit come built in.
- **Cons**: a cloud account, a cost and a network call for each decryption, before hosting is chosen. Much more to explain for one sandbox company.
- **Why not now**: revisit in ADR-0003 if production needs it.

### Which tokens are stored

**Only the refresh token, with a new access token for each QuickBooks call**
- **Pros**: one less secret in the database.
- **Cons**: every call becomes a token exchange. That means many more rotations, more waits on the lock and more chances to break Intuit's one-exchange-at-a-time rule.
- **Why not**: the access token is encrypted like the refresh token, and keeping it for its hour cuts the exchanges to about one an hour.

### How to avoid two renewals at the same time

**No lock**
- **Pros**: no transaction around the Intuit call.
- **Cons**: two requests near the expiry both renew. The second gets `invalid_grant`, and Intuit may revoke the tokens, which forces a reconnect at random.
- **Why not**: it breaks the rule Intuit documents.

**A lock in memory (one shared promise per process)**
- **Pros**: no database lock.
- **Cons**: it protects only one process. The dev server, the tests and serverless instances run several.
- **Why not**: it does not prevent the failure it is meant to prevent.

**PostgreSQL advisory lock keyed on the `realmId`**
- **Pros**: works across processes, like the row lock.
- **Cons**: one more concept to explain (lock keys, hashing the `realmId`) for the same result.
- **Why not**: the row lock is tied to the data it protects and is easier to explain.

**A background job that renews about every 50 minutes**
- **Pros**: the token is always fresh.
- **Cons**: it needs a scheduler, which does not exist until ADR-0003, and it renews even when nobody uses the app.
- **Why not now**: renewal on demand meets CA-1.1.

## Consequences

### Positive
- A leaked dump or backup does not give usable tokens without the key.
- Concurrent renewals make one call to Intuit. A test proves this on a real PostgreSQL server.
- A small module on the Node.js standard library and plain HTTP calls, with no Intuit SDK. Each line can be explained in an interview.
- Losing the key costs a reconnect, not business data.

### Negative
- The app owns encryption code. Mitigation: only AES-256-GCM from `node:crypto`, a random IV per value, and tests for a wrong key, changed data and values swapped between rows.
- The transaction holds a database connection and the row lock during the Intuit call. Mitigation: a timeout on the call, and the renewal runs at most about once an hour per company.
- Key rotation is not built. The `v1` prefix versions the storage format; it does not say which key was used. Rotation will need a key id in each stored value, or a period that tries both keys. Until then, a new key means reconnecting.

### Risks
- **Intuit renews but the app does not save.** Intuit changes the refresh token, but the transaction rolls back and the old one stays in the database, where it no longer works. This happens when (a) the process stops or the commit fails after Intuit answered, (b) the timeout fires after Intuit already processed the renewal, or (c) Intuit answers with success but a field fails validation. Mitigation: the next call ends in `needs_reconnect`, and the user reconnects. The runbook covers "QuickBooks authorization expired or revoked" (CA-3.5). The validation follows the response documented by Intuit and ignores extra fields.
- **The key leaks together with the database.** Mitigation: the key lives only in environment variables, never in the database or the repository. Locally it sits in the same `.env` file as `DATABASE_URL`, so that file must be readable only by its owner (`chmod 600 .env`). The secret scan runs in CI. The production key is set at the host (ADR-0003).
- **The QuickBooks routes have no login until MOL-39.** Anyone who reaches the app could start a connection or replace it. Mitigation: `pnpm dev` and `pnpm start` listen only on `127.0.0.1`, so other machines on the network cannot reach the app. MOL-39 must be done before deploy (MOL-33).
- **The one-time code appears in request logs.** The callback URL carries the authorization code. Mitigation: the Next.js request log skips the callback route. At deploy (MOL-33), check that the host's access logs do not keep the query string either.

## Sources

Checked on 2026-12-18:
- [Set up OAuth 2.0](https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/oauth-2.0)
- [Authorization FAQ](https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/faq)
- [Set redirect URIs](https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/set-redirect-uri)
- [OpenID discovery document (sandbox)](https://developer.api.intuit.com/.well-known/openid_sandbox_configuration)
