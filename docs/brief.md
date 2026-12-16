# Client brief: Pinewell Mechanical Services

> **SIMULATED CLIENT.** This is a portfolio project, not a product and not a real engagement.
> Pinewell Mechanical Services, its people and its vendors are fictional. Any match with a real
> business is accidental. No real client data is used anywhere in this repository.
> Every number marked *(simulated)* is an assumption chosen for the story. It is not market data.

**Status:** Approved by Henrique on 2026-12-15 · **Version:** 2026-12-15

## 1. Who the client is

| | |
|---|---|
| Company | Pinewell Mechanical Services, LLC (fictional) |
| What they do | HVAC and plumbing contractor in the US Midwest. Installs and repairs systems for homes and small commercial buildings. |
| Size | 42 employees, about $7.5M yearly revenue *(simulated)* |
| Accounting system | QuickBooks Online, one company file, USD only |
| Finance team | **Dana Whitfield**, Controller (about 20% of her time on AP). **Priya Raman**, AP clerk (about 60% of her time on AP). **Tom Brandt**, owner, approves large bills. An outside CPA firm reviews the books at month end. |
| Vendors | About 26 vendors send most of the invoices: pipe and parts suppliers, electrical wholesalers, filter makers, fuel cards, equipment rental, office supplies. |
| Volume | About **240 vendor invoices per month** *(simulated)* |

How the volume splits *(simulated)*:

- About 170 invoices (70%) belong to a **purchase order (PO)**. Project managers raise POs in QuickBooks before they buy materials.
- About 70 invoices (30%) have no PO: fuel, utilities, rent, software subscriptions.
- About 95% arrive as **PDF attachments by e-mail** to a shared inbox (`ap@pinewell.example`). The rest are paper or vendor portals. Those are outside this project.

## 2. The pain

Priya types every invoice into QuickBooks by hand. Three things hurt:

1. **Time.** Each invoice takes about 6 minutes, so about 24 hours a month of typing and checking *(simulated)*.
2. **Duplicates.** Vendors re-send invoices (a reminder, a forward, a "corrected" copy). When one slips through, the company pays twice. About 1 in 100 invoices is a duplicate *(simulated)*, and about one duplicate per quarter gets paid *(simulated)*.
3. **Amount differences.** The invoice total does not match the PO (price change, extra freight, wrong quantity). It is found by eyeballing. About one a month is paid anyway *(simulated)*.

The checks are all things a careful person can do, but they are slow, repetitive and easy to skip at month end.

## 3. How it is done today

| # | Step | Who | Avg. time *(simulated)* |
|---|---|---|---|
| 1 | Open the e-mail, download the PDF, save it with a name | Priya | 0.75 min |
| 2 | Read the invoice and find the vendor in QuickBooks | Priya | 0.50 min |
| 3 | Search the vendor's existing bills for the same invoice number or amount (duplicate check) | Priya | 0.75 min |
| 4 | Find the PO, by the number on the invoice or by vendor and project | Priya | 1.00 min |
| 5 | Compare invoice with PO: total, lines, quantities | Priya | 1.00 min |
| 6 | Type the Bill into QuickBooks (vendor, dates, terms, lines, accounts) and attach the PDF | Priya | 1.50 min |
| 7 | When something is off, write to the vendor or the project manager and wait | Priya | 0.50 min (averaged over all invoices) |
| | **Total per invoice** | | **6.00 min** |
| 8 | Weekly bill run: Dana reviews the new bills in QuickBooks and approves them for payment | Dana | not counted above |

Approval rules today are in a one-page PDF policy, partly in people's heads (see `discovery.md`).

## 4. What the process costs today *(all simulated)*

| Cost | How it is estimated | Per year |
|---|---|---|
| Typing and checking | 240 invoices × 6 min = 24 h per month × $30 per hour (loaded cost, assumed) × 12 | $8,640 |
| Duplicate payments that slip through | 4 per year × $1,800 average (assumed) | $7,200 |
| Overpayments from amount differences | 12 per year × $400 average (assumed) | $4,800 |
| **Total** | | **$20,640** |

Not counted: the time to recover duplicate payments, vendor relationships, late fees. Counting them would only be a guess.

**What this project does and does not prove.** The case study will not claim these savings. The project measures one thing: how often the agent reads fields correctly and makes the safe decision on a set of synthetic invoices (see the eval target in `scope.md`). Time saved is a story for the simulated client, not a measured result.

## 5. What the client wants

Dana's request *(simulated)*: "Stop retyping invoices. Never pay one twice. Show me anything that does not match its PO. But nothing may reach QuickBooks until a person says yes."

The agent therefore **prepares** each Bill and explains what it found. A person approves. Only then does the Bill go into QuickBooks, and every step is recorded.

## 6. How the work is organized

This is the first of a series of portfolio projects. The work follows three phases: **scope** (these documents), **validation** (evals on labeled cases), **delivery** (live app, runbook, case study).

| Document | Purpose |
|---|---|
| `docs/brief.md` | This file: who, what hurts, how it is done today |
| `docs/discovery.md` | The questions a Forward Deployed Engineer would ask, with simulated answers |
| `docs/scope.md` | What is in, what is out, risks, acceptance criteria, eval targets |
