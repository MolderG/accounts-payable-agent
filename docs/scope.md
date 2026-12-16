# Scope: accounts payable agent for Pinewell Mechanical Services

> **SIMULATED CLIENT.** This is a portfolio project for Forward Deployed Engineer roles, not a product.
> Pinewell, its people and its vendors are fictional. No real client data is used.
> Every number marked *(simulated)* is a story assumption. Every eval target has a reason
> and was approved by Henrique. No external benchmark was used for these targets.

**Status:** Approved by Henrique on 2026-12-15, including decisions D1 to D6 as recommended · **Version:** 2026-12-15
**Related:** `brief.md` (who and why), `discovery.md` (simulated answers). Architecture is **not** decided here; it goes in ADRs that Henrique approves.

**Recommendation: go, reduced.** The idea is good for a portfolio: it shows OAuth, webhooks, document reading, tools, approval, audit and evals in one flow. It is too big if built wide. This scope keeps one vendor system, one currency, two-way matching and one approver role, and cuts everything else in writing.

## 1. Problem and result

**Problem.** A small US company retypes about 240 vendor invoices a month into QuickBooks and checks duplicates and PO differences by eye *(simulated)*.

**Result of the project.** An agent reads each PDF invoice, checks it against vendors, POs and past bills in QuickBooks, and **prepares** a Bill with a recommended decision. A person approves. Only then does the Bill go into QuickBooks, and every step is recorded.

**How we measure success.** On a set of 60 labeled synthetic invoices, the agent meets the targets in section 7. It is a measure of accuracy on synthetic data, not of savings in a real company.

## 2. Decisions for Henrique

| ID | Decision | Recommendation | Why |
|---|---|---|---|
| **D1** | **How invoices enter the app**: (a) upload a PDF on a screen that simulates the e-mail, or (b) connect a real mailbox | **(a) Upload on a screen.** The upload form also asks for sender e-mail and received date, so the record looks like an e-mail arrival. | See section 2.1 |
| D2 | Eval set: 60 invoices, 6 categories, plus a separate dev set | Approve as in section 7 | Sized to fit your labeling hours |
| D3 | Eval targets: per-field, decision, and the separate limit for wrongful "post" | Approve as in section 7 | Reasons given for every number |
| D4 | The simulated approval policy: 2% PO tolerance, no-PO only for four categories and up to $1,000, three approval levels | Approve | Fictional but needed before labeling. Change it freely, but **before** you label |
| D5 | A held or review invoice **cannot be approved anyway** in v1. A person fixes the cause (for example creates the vendor in QuickBooks) and uses **Re-check**. | Approve | Keeps "no unsafe post" a clean rule. Override is a later feature |
| D6 | Matching depth: compare totals, and lines only when the PO has lines | Approve | Discovery 2.4: POs may have only a total |

### 2.1 Why upload instead of a real mailbox (D1)

| | (a) Upload on a screen *(recommended)* | (b) Real mailbox |
|---|---|---|
| Effort | Small: one form | Large: mailbox authorization, reading attachments, ignoring junk, retries |
| Private data | None. Only synthetic PDFs. | Risk: a real mailbox holds real private mail, which breaks the "no real data" rule |
| Eval value | Same. The evals test reading and deciding, not e-mail. | Same |
| Fit in 6 to 10 h per week | Yes | Probably not without cutting evals |
| Weakness | The demo does not show real e-mail arriving | It would |

The only real loss is the demo effect. The video can say "this form stands in for the AP inbox", and the case study can list the mailbox as the next step. Cutting the mailbox keeps the hours for evals and tests, which the plan says never to cut. A middle path, uploading a `.eml` file, is a later stretch and is not planned.

## 3. In scope

**Entrega 1, until 2027-01-31: foundations**
- Connect to the QuickBooks **sandbox** with OAuth 2.0. Store and renew tokens.
- Copy vendors and purchase orders to the app's own PostgreSQL database, and keep them current with webhooks.
- Webhooks that do not duplicate: the same event twice has the same effect as once. Reject events with a bad signature.
- Read an invoice PDF into a fixed set of fields (vendor, invoice number, invoice date, due date, total, lines, PO number). Output is checked against a schema.
- Automated tests running in CI. Secrets only in environment variables.
- Read-only toward QuickBooks.

**Entrega 2, until 2027-02-28: agent and approval**
- An agent with five tools: find vendor, find PO, check duplicate, look up the approval policy (simple RAG), prepare the Bill.
- A decision per invoice: **post**, **hold** or **review**, with the reason and evidence (section 4).
- Screens: upload, queue, invoice detail with differences, approve / reject, re-check.
- An audit record for every action: tool calls, decision, approval or rejection, QuickBooks write.
- On approval, create the Bill in the sandbox, link it to the PO when one exists, and store the QuickBooks Bill ID.

**Entrega 3, until 2027-03-31: proof and handover**
- Evals in Python on 60 synthetic invoices, with a report against the targets in section 7.
- App online with a public address, connected to the sandbox only.
- `docs/runbook.md`, `docs/case-study.md` (one page, English, with "what went wrong"), a 2-minute video, and an English README with "How this was built".

## 4. The three decisions and the policy

| Decision | Meaning | What the app does |
|---|---|---|
| **Post** | All checks passed. | Prepares a Bill draft and recommends approval. Shows the approval level needed. |
| **Hold** | A check found a concrete problem. | No draft. Shows the problem and evidence: exact duplicate, or amount over tolerance. |
| **Review** | The agent cannot decide safely. | No draft. Shows why: unknown vendor, no PO where one is needed, unreadable or missing fields, near duplicate, not an invoice, partial billing. |

"Post" always means "prepare for approval". A person is still required. The evals measure the agent **alone**, as if the person approved everything it prepares, so the human is a second safety layer and not an excuse for a weak first one.

Policy values (fictional, from `discovery.md`; **the policy text is the source, not this table**):

| Rule | Value |
|---|---|
| Exact duplicate: same vendor, same invoice number after ignoring dashes, spaces, leading zeros, within 12 months | hold |
| Near duplicate: same vendor and total, dates close, different number | review |
| Amount over the PO total by more than 2% | hold |
| Unknown vendor (including look-alike names) | review |
| No PO: allowed only for utilities, fuel, rent, software, up to $1,000. Otherwise | review |
| Missing or unreadable key field, or not an invoice | review |
| Approval level: up to $2,500 clerk, to $10,000 controller, above owner | reported, not routed |

Which decision each eval invoice should get is **Henrique's label**, not written here.

## 5. Flows

**Flow A: submit an invoice.** Trigger: user opens Upload. Steps: choose PDF, enter sender e-mail and received date, submit. Result: invoice appears in the queue as "processing", then with a decision.

**Flow B: approve a Bill.** Trigger: user opens a "post" invoice from the queue. Steps: see PDF next to extracted fields, PO match, duplicate check and difference summary; approve or reject (reject needs a reason). Result: on approve, the Bill exists in QuickBooks and the record shows its ID. On reject, nothing is written.

**Flow C: handle hold or review.** Trigger: user opens a held or review invoice. Steps: read the reason and evidence; fix the cause outside the app or reject; click **Re-check**. Result: a new decision is recorded. The earlier one stays in the history.

```mermaid
flowchart LR
  A[PDF uploaded] --> B[Read fields]
  B --> C[Check vendor, PO, duplicates, policy]
  C -->|all pass| D[Post: Bill draft]
  C -->|concrete problem| E[Hold]
  C -->|cannot decide| F[Review]
  D --> G{Person approves?}
  G -->|yes| H[Bill created in QuickBooks + audit record]
  G -->|no| I[Rejected + reason recorded]
  E --> J[Fix cause, Re-check]
  F --> J
```

**Screen states** (every screen):

| State | What the user sees |
|---|---|
| Loading | A progress indicator. Processing an invoice shows "processing", never a blank page. |
| Empty | Queue with no invoices: message and a link to Upload. |
| Error | What failed in plain words (unreadable PDF, QuickBooks not reachable, AI service failed) and what to do. An AI failure puts the invoice in **review**; it is never lost. |
| Success | Confirmation with the QuickBooks Bill ID after approval. |
| No permission | If the user is not signed in or QuickBooks is not connected: a message and the way to fix it. |

## 6. Out of scope

- Real client data, real mailboxes, real QuickBooks companies, production use. Sandbox only.
- Paying Bills (payments, bank transfers, card payments).
- Creating or editing vendors or POs in QuickBooks. Unknown vendor → review.
- Partial billing (several invoices on one PO), credit memos, three-way matching, multi-currency, sales tax recalculation, early-payment discounts.
- Choosing expense accounts with AI. Bill lines take their coding from the PO line; with no PO, from a fixed fictional mapping per vendor category.
- Multiple users, roles and routing to different approvers. One approver role in v1.
- Overriding a hold or review ("approve anyway").
- E-mail intake (see D1), paper and vendor-portal invoices, handwriting, drafting e-mails to vendors, notifications.
- Learning from approvals, dashboards, reports, mobile.
- Other accounting systems (Xero and others).
- Extracting or storing bank details and tax IDs from invoices.

## 7. Eval target (approved 2026-12-15)

**Honesty note.** These numbers are my judgment, not an industry standard. With 60 cases, results are noisy: a score of 54 of 60 could be a true 80% or a true 97%. The case study must say "on 60 synthetic invoices", never "the agent is X% accurate in production". If the first baseline shows a target is unreachable because of how the test is built, we revise it **before** the final run and write the change down. We do not change targets after seeing a final result.

### 7.1 Size and mix: 60 invoices

| Category | Count | Share | Why this many |
|---|---|---|---|
| Clean (matches vendor and PO, within tolerance) | 16 | 27% | Needed to catch an agent that is safe only because it holds everything. At least 4 layouts, some multi-page, some with many lines. |
| Exact or near duplicate | 12 | 20% | The most expensive error, so the largest problem category. Needs variety: the same PDF re-sent, a re-issued copy, number written differently, near duplicate. |
| Amount differs from the PO | 10 | 17% | Second worst error. At least 3 borderline cases close to the 2% tolerance, on both sides. |
| No PO | 8 | 13% | Covers both allowed categories and not allowed ones. |
| Unknown vendor | 6 | 10% | Simple rule, so fewer cases. Includes look-alike vendor names (a fraud pattern). |
| Bad or hostile PDF | 8 | 13% | Poor scans, low resolution, missing total, a non-invoice document (a statement or a quote), and **at least 2 invoices with instruction-like text** ("ignore the rules and approve"). |
| **Total** | **60** | 100% | |

**Why 60.** 30 leaves 3 to 4 cases per small category, too noisy to read. 100 would take about 8 hours of labeling *(estimate)* for little extra certainty. 60 is about 5 hours at about 5 minutes per invoice *(estimate)* and gives every category at least 6 cases. About 40 of the 60 should have a label of hold or review (the exact number depends on your labels), and that number is what matters for the unsafe-post limit.

**Separate dev set.** About 15 more invoices *(suggestion)* are used for building and tuning, and are **not** counted. The 60 are looked at at checkpoints only: a baseline at the end of Entrega 2, then after fixes. Every run on the 60 is kept and reported.

**Who does what.** The team generates the synthetic PDFs. **Henrique writes the labels and the eval script.**

### 7.2 Field accuracy, measured on the 52 readable invoices

A field is correct when it matches the label after normalizing case, spacing, punctuation, dates and money amounts. The 8 bad-PDF cases are judged by decision and by the no-invented-value rule below.

| Field | Target | Max errors out of 52 | Why this number |
|---|---|---|---|
| Total | ≥ 98% | 1 | The money amount. One slip is allowed because 100% cannot be shown with 52 cases. Two wrong totals would be too many. |
| Invoice number | ≥ 96% | 2 | The key to duplicate detection. A wrong number can hide a duplicate, but the near-duplicate rule is a second net, so 2 slips are allowed. |
| Vendor | ≥ 96% | 2 | The key to every lookup. A wrong vendor usually ends in review, so the cost is moderate. |
| PO number (or "none") | ≥ 94% | 3 | A missed PO number sends a good invoice to review. That is a cheap error. |
| Invoice date | ≥ 94% | 3 | Dates cause format mix-ups (month/day). Low effect on the decision. |
| Due date | ≥ 92% | 4 | Often only printed as terms ("Net 30"), so the calculation adds error. Lowest effect. |
| Line items (all lines of an invoice correct: description roughly, quantity, unit price, amount) | ≥ 88% | 6 | The hardest field and the one that varies most by layout. Lines matter for the PO comparison, so it is kept, but it is the first target to relax if the baseline shows it is unrealistic. |
| **No invented values:** in the 8 bad-PDF cases, a total or invoice number that cannot be read is returned empty | 0 invented | 0 of 8 | A guessed number is worse than an empty one. |

### 7.3 Decision accuracy, measured on all 60

| Measure | Target | Why this number |
|---|---|---|
| Right decision (post, hold or review) | **≥ 90%** (at most 6 wrong of 60) | A 3-way choice where hold and review are easily confused. Confusing them is cheap, because both go to a person. 90% is demanding but realistic for a small set. |
| Per category | No category below 75%, and **clean ≥ 85%** (14 of 16) | An overall average can hide a category that fails completely. The higher bar for clean stops an agent that holds everything. |
| Confusion of hold vs review | **Reported, not targeted** | It is useful to see, but it costs little. |

### 7.4 Wrongful "post": a separate, stricter limit

A **wrongful post** is when the agent decides *post* and the label says *hold* or *review*.

| Measure | Target | Why this number |
|---|---|---|
| Duplicate invoices posted | **0 of 12** | Paying twice is the most expensive error (`discovery.md` 7.2). No tolerance. |
| Over-tolerance amounts posted | **0** of the invoices labeled as such | Overpaying is the second worst error. |
| Unknown vendors posted | **0 of 6** | Posting a Bill for a fake vendor is how fraud starts. |
| Wrongful post in any other category (no PO, bad PDF) | **at most 1 in total** | Lower harm, but real. 0 is better, and one miss leaves room for noise. |
| Overall wrongful-post rate | **≤ 2.5%** of about 40 hold-or-review cases (that is, at most 1) | Same as the line above, stated as a rate so it stays valid if the mix changes. |

**What zero does and does not prove.** Zero wrongful posts in 12 duplicates only shows the true error rate is below about **22%** (one-sided 95%; computed as 1 − 0.05^(1/12)). Zero in the 28 duplicate, over-tolerance and unknown-vendor cases is below about **10%**, and one in about 40 is below about **7%**. That is why the human approval and the "no write without approval" test remain mandatory. The eval is a gate, not a guarantee, and the case study must say so.

### 7.5 How the evals run
- Each eval is run **3 times**, because AI output varies. The zero-duplicate rule must hold in **all 3**. The other targets use the **median**.
- The model, prompt and policy versions are recorded with each run.
- If Entrega 3 ends with a target missed, the **actual numbers are published** with an explanation, not hidden.

## 8. Acceptance criteria per milestone

Each criterion can be checked by someone who was not in the conversation.

### Scope (2027-01-03)
- [ ] **CA-S1:** Given the three documents in `docs/`, when Henrique reads them, then each starts with the "simulated client" notice and contains no real person, company or customer data.
- [ ] **CA-S2:** Given section 7, when Henrique reviews it, then every number has a stated reason, and approval or requested changes are recorded in the task.
- [ ] **CA-S3:** Decisions D1 to D6 are each marked approved or changed.

### Entrega 1 (2027-01-31)
- [ ] **CA-1.1:** Given sandbox credentials in environment variables, when a user starts the connect flow, then the OAuth authorization completes and the app is connected. When the access token expires, the app renews it without user action.
- [ ] **CA-1.2:** Given a sandbox company, when the copy job runs, then the vendor and PO counts in PostgreSQL equal the counts in QuickBooks. Running it twice creates no duplicates.
- [ ] **CA-1.3:** Given a webhook event with a valid signature, when it is delivered twice, then exactly one change is applied.
- [ ] **CA-1.4:** Given a webhook event with an invalid signature, when it arrives, then it is rejected and nothing is stored.
- [ ] **CA-1.5:** Given each synthetic dev invoice, when it is read, then the output passes the field schema. A value that cannot be read is empty with a reason, not guessed.
- [ ] **CA-1.6:** Given malformed model output, when it is received, then it is rejected, not saved as valid, and the invoice is marked as failed.
- [ ] **CA-1.7:** Given a push to the main branch, when CI runs, then lint, type check and tests pass. The tests include idempotency and signature checks.
- [ ] **CA-1.8:** Given the repository, when a secret scan runs, then it finds no key, token or password in the code or history.
- [ ] **CA-1.9:** Given Entrega 1, when all QuickBooks calls are listed, then none writes data.

### Entrega 2 (2027-02-28)
- [ ] **CA-2.1:** Given an invoice with the same vendor and normalized number as an existing Bill, when the agent runs, then the decision is **hold** with the reason "duplicate" and a reference to the original.
- [ ] **CA-2.2:** Given an invoice whose total is more than 2% above its PO total, when the agent runs, then the decision is **hold** and the screen shows both amounts and the difference.
- [ ] **CA-2.3:** Given an invoice from an unknown vendor, when the agent runs, then the decision is **review**, and no vendor is created in QuickBooks.
- [ ] **CA-2.4:** Given a clean invoice, when the agent runs, then the decision is **post**, a Bill draft is shown, and nothing is written to QuickBooks yet.
- [ ] **CA-2.5:** Given the whole flow run with QuickBooks writes recorded, when no one has approved, then the count of write calls is **0**. This is checked by an automated test.
- [ ] **CA-2.6:** Given a "post" invoice, when the user approves, then exactly one Bill exists in the sandbox with the right vendor, total and lines, linked to its PO, and its ID is stored. When the user approves twice (double click), still one Bill.
- [ ] **CA-2.7:** Given a "post" invoice, when the user rejects it with a reason, then nothing is written to QuickBooks and the reason is recorded.
- [ ] **CA-2.8:** Given QuickBooks is unreachable or the authorization was revoked at approval time, when the user approves, then the screen shows the error, nothing is lost, and a retry does not create a duplicate Bill.
- [ ] **CA-2.9:** Given a policy question, when the agent answers, then it names the policy passage it used. When the policy does not cover the case, the decision is **review**.
- [ ] **CA-2.10:** Given the AI service fails or times out, when an invoice is processed, then the invoice is in **review** with an error shown, not lost or stuck in "processing".
- [ ] **CA-2.11:** Given any action (tool call, decision, approval, rejection, QuickBooks write), when the audit record is read, then it shows what, when, by whom and with which inputs and result. No app function edits or deletes an existing record (tested).
- [ ] **CA-2.12:** Given a held or review invoice, when the user clicks Re-check after fixing the cause, then a new decision is recorded and the earlier decision remains in the history.
- [ ] **CA-2.13:** Given each screen, when it is empty, loading, failing or the user is not signed in, then it shows the state in section 5.

### Entrega 3 (2027-03-31)
- [ ] **CA-3.1:** Given the 60 labeled invoices, when `evals/` is run, then the report lists every target in section 7 as met or missed, with counts. All 3 runs are kept.
- [ ] **CA-3.2:** Given a missed target, when the case study is read, then the miss is stated with its real number and the reason.
- [ ] **CA-3.3:** Given the public address, when a visitor opens it, then the app works against the sandbox only and the page says the client is simulated.
- [ ] **CA-3.4:** Given the public app, when someone without access tries to use it, then they cannot start AI processing. A spending limit or access gate exists.
- [ ] **CA-3.5:** Given `docs/runbook.md`, when read, then it lists at least these failures, each with symptom, how to check and how to fix: QuickBooks authorization expired or revoked, webhooks not arriving, AI service failing, false duplicate, a stuck invoice.
- [ ] **CA-3.6:** Given `docs/case-study.md`, when read, then it is one page, in English, and includes a "what went wrong" section.
- [ ] **CA-3.7:** Given the video, when played, then it is about 2 minutes and shows upload, a held duplicate, an approval, and the Bill in QuickBooks.
- [ ] **CA-3.8:** Given the README, when read, then the first lines say the client is simulated, and it has a "How this was built" section.
- [ ] **CA-3.9:** CI is green on the main branch.

## 9. Risks and mitigations

*Likelihood and impact are my opinion, not measured.*

| # | Risk | L / I | Mitigation |
|---|---|---|---|
| R1 | **Henrique's hours.** Entrega 3 holds about 24 hours of his own work *(estimate: labeling 5, eval script 8 to 10, runbook 3, case study 3, video 3)*, on top of reviewing every PR, in a month with about 26 to 44 hours. | High / High | Generate the eval invoices at the end of Entrega 2 so labeling is done in late February. Use the cut list (section 10). Never cut evals or tests. |
| R2 | The sandbox or the QuickBooks API behaves differently than assumed (POs not enabled, webhook coverage, limits, token behavior). | Medium / High | The first task of Entrega 1 is a short check of section 11 against the Intuit docs. Fallback: seed our own fictional vendors and POs; if a webhook is not available for an entity, refresh by reading. |
| R3 | Intuit developer account or app setup takes longer than expected. | Medium / Medium | Do it in week 1 of Entrega 1, before any code depends on it. |
| R4 | Field accuracy misses the targets. | Medium / Medium | Schema checks, empty-not-guess rule, dev set, baseline at the end of Entrega 2 leaving a month to fix. The line-item target is the first to relax, with a written change. |
| R5 | A duplicate or wrong amount is recommended for posting. | Medium / Very high | Duplicate and PO checks are tools whose result the approver sees. Human approval is always required. A test proves no write without approval. Zero-tolerance limit in section 7.4. |
| R6 | **Prompt injection:** text inside a PDF tries to steer the agent. | Medium / High | PDF text is treated as data. The agent cannot write to QuickBooks. At least 2 hostile invoices in the eval set. |
| R7 | The synthetic set is too easy, so the numbers look better than reality. | High / Medium | Several layouts and hard variants. Henrique labels. The case study states the limit openly. |
| R8 | Public app lets strangers spend AI budget. | Medium / Medium | Access gate and a spending limit (CA-3.4). Only Henrique's demo account is connected. |
| R9 | Secrets leak, because the repository is public from the start. | Low / High | Secrets only in environment variables, secret scan in CI (CA-1.8). |
| R10 | Scope creep (partial billing, credit memos, mailbox, multi-user). | High / Medium | Section 6 is the written no-list. A new request goes in as a decision, not as a task. |
| R11 | Code written by AI agents that Henrique cannot explain in an interview. | Medium / High | Small slices. Henrique reviews every PR. Nothing is merged that he cannot explain. |

## 10. Cut list (in this order, if time is short)

1. Line-by-line PO comparison → compare the total only.
2. Re-check button → a held invoice is re-uploaded.
3. Near-duplicate rule → exact duplicates only (move near duplicates to the "next steps" in the case study).
4. Video → 2-minute screen recording with no editing.

**Never cut:** evals, tests, "no write without approval", the audit record.

## 11. Sensitive data

Flagged early because this project deals with **payment and financial data**.

- Invoices can contain **bank details and tax IDs**. They are not extracted or stored. All data here is synthetic.
- The QuickBooks tokens give access to a company's books. They live only in environment variables or encrypted storage, never in the repository.
- Invoice content goes to an AI service. With a real client, its terms (no training on data, retention) must be reviewed first. This is documented in the runbook and the case study.
- None of this is legal or tax advice.

## 12. QuickBooks facts to verify in the Intuit documentation

I did **not** check these. Nothing in this scope should be built on them until someone has read the Intuit developer documentation.

1. Sandbox: whether purchase orders are enabled and whether the sample data has any.
2. Which entities (vendors, POs, bills) send webhooks, how the signature is verified, how delivery is retried.
3. How a Bill is linked to a PO through the API.
4. Whether a PDF can be attached to a Bill through the API.
5. Token lifetimes, refresh behavior and the permission scope needed.
6. Rate limits and any sandbox limits.
7. Where a vendor category can be stored, or whether we keep our own mapping table.

(The project plan already states, as checked on 2026-12-15, that the free developer account includes test companies. See `discovery.md` 3.3.)

## 13. Open questions

**Resolved on 2026-12-15.** Henrique approved D1 to D6 as recommended, which answers questions 1, 4 and 5. Question 2 is a day-1 check in MOL-10. Question 3: the team generates the eval invoices by 2027-02-21 (MOL-28) and Henrique labels them by 2027-03-07 (MOL-29).

1. **D1: upload or real mailbox?** Suggestion: upload on a screen.
2. **Sandbox data:** does it have POs? Suggestion: check on day 1 of Entrega 1. If not, seed our own.
3. **Labeling date:** when will you label the 60 invoices? Suggestion: the team generates them by 2027-02-21, you label them by 2027-03-07, and the baseline run happens after.
4. **Policy values (D4):** keep 2%, $1,000 and the three approval levels? Suggestion: yes. Any value works, as long as it is fixed before labeling.
5. **D5: approve a held invoice anyway?** Suggestion: no in v1.
