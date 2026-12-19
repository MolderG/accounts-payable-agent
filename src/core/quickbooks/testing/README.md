# Recorded Intuit answers

Real answers of the **Intuit QuickBooks sandbox**, used as the Intuit "answer" in tests. They are
sample data of the Intuit sandbox, not data of any person or company. Intuit is always a fake in
the tests (`fake-intuit.ts`): nothing here is sent anywhere.

| File                        | Query (GET, `minorversion=75`)                                                                  |
| --------------------------- | ----------------------------------------------------------------------------------------------- |
| `vendor-query.sandbox.json` | `SELECT * FROM Vendor WHERE Active IN (true, false) ORDERBY Id STARTPOSITION 1 MAXRESULTS 1000` |
| `vendor-count.sandbox.json` | `SELECT COUNT(*) FROM Vendor WHERE Active IN (true, false)`                                     |

Recorded on 2026-12-19. The file holds the JSON body only: no header, no token and no company
id (the company id is checked to be absent before the file is used).

The vendors carry fields that the app must **not** store (account number, address, phone). They
stay in the file on purpose, because a test proves that they never reach the database. The
sandbox company has no inactive vendor, so the tests that need one change a copy in memory.

## Record it again

Only when Intuit changes the answer. Use a throwaway script that is not committed:

1. Take the access token with `getAccessToken` and the company with `getLatestConnection`.
2. Send the two queries above (GET, with `Authorization: Bearer <token>` and
   `Accept: application/json`) to
   `https://sandbox-quickbooks.api.intuit.com/v3/company/<realmId>/query?query=<query>&minorversion=75`.
3. Write the JSON body of each answer to the files above. Nothing else.
4. Search the files for the company id, `Bearer` and `token`. None may appear.
5. Delete the script.
