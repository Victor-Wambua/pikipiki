# Decisions

Short architecture decision records. Each has the context, the options, the decision and what it costs. The last
section says what I would change with more time.

## ADR 1. Real server code, running in the browser (Pattern A)

**Context.** The product is a back-office and rider workflow. The demo has to work with no hosting, no shared state and
no secrets, and the code a reviewer reads should be the code a deployment would run.

**Options.** (a) A mocked front end with canned data. (b) A Cloudflare Worker and D1 shared by every visitor. (c) The
real Hono routes, services and SQL running in the page on SQLite compiled to WebAssembly (`sql.js`), with the database
file kept in IndexedDB.

**Decision.** (c). `fetch('/api/*')` is answered by the Hono app inside the page; the same files run on Node in the
tests (`node:sqlite`) and the same tests run again against `sql.js` (`npm run test:sqljs`). Node built-ins never appear
in the domain code; the two database drivers sit behind one small `Db` interface.

**Consequences.** Per-visitor state, so a Reset demo control is required and is provided. The visitor can edit their own
database in DevTools, which is acceptable for demo data and is called out in `THREATS.md`. The WebAssembly engine is 329 KB
gzipped, so it is loaded only after a screen needs data (ADR 11).

## ADR 2. Money is whole shillings, in integers, with an append-only journal

**Decision.** Every amount is an integer number of whole Kenyan shillings (`shared/money.ts`); there is no float anywhere
near an amount, and every division goes through one rounding helper. The journal, receipts, allocations, late fees,
schedule days, versions and the audit log have `BEFORE UPDATE` and `BEFORE DELETE` triggers that refuse the write. Other
triggers cap an allocation by its payment and its target, cap a late fee by its flat amount, its monthly cap and its total
cap, stop a fee on anything but a payment slot, keep receipt and transfer-note numbers gapless, stop a test payment from
touching a balance, freeze a contract's agreed terms, refuse a bike on two live contracts and refuse an approval by the
person who proposed it.

**Why triggers as well as code.** The service layer is what normally enforces these. The database is the last line: a bug
in a later change, or a hand-written query, still cannot break a money rule. `verifyBooks` re-checks every invariant from
the stored rows, independently of the code that wrote them, and runs in the tests and on the Records screen.

**Consequences.** A correction is a new row (a waiver, a refund, a closure), never an edit. A reschedule closes what was
owed on open slots and creates new slots (ADR 5) instead of changing amounts.

## ADR 3. A flat finance charge in shillings, never interest

**Decision.** The only extra cost of paying over time is one flat finance charge. A template stores it as a share of the
balance after the deposit, but it becomes **one shilling amount when a contract is agreed**, is shown before anything is
agreed, is split across the payments with the integer quotient (the remainder goes to the last payment, once), and never
grows. There is no accrual and no compounding. Total to pay is cash price plus the charge, exactly.

**Why.** A rider cannot judge a rate over a year of daily payments; they can judge a number. A lender or a SACCO lending
money may fall under financial regulation, and a lease-to-own contract may be treated differently from a loan. The product
does not decide which; it says plainly that it is not legal advice and that a financier should confirm with a professional.

## ADR 4. One allocation rule, price first inside a payment

**Decision.** Every payment is applied in the same order: late fees (oldest first), then the oldest day owed, then days
ahead in date order. Inside one payment slot, money covers the price of the bike first and the finance charge second.

**Why.** The rider's real question is "how much of what I paid went to the bike, and how much to fees". A fixed rule
answers it the same way for everyone and makes it testable (the allocations plus the credit equal the payment, to the
shilling; the order is a property test). Principal-first also gives an honest, integer definition of yield (finance
charge collected against charge due).

**Consequences.** Paying ahead pays the earliest future day, so each paid day shortens the days to own by one paying day.
Money left when nothing is owed is credit, held visibly and raised to a manager, never silently kept.

## ADR 5. A schedule is positions; dates are derived

**Decision.** A payment slot has a position in a sequence of candidate dates. Daily: every day after the agreement date
except the contract's rest weekday. Weekly: every seventh day. The due date of a slot is the position-th candidate that is
not an approved off-day. Positions never change; approved off-days are stored; dates are derived by one pure function.

**Why.** Off-days must move the end date by exactly their number and must never create arrears. If dates were stored,
approving a garage week would mean rewriting up to 300 rows, which an append-only ledger forbids. Derived dates make the
rule a property test (the final date equals the N-th candidate that is not off; no due date moves earlier; a date before the
first off-day does not move) and make "days to own" a function of the schedule, never a typed number.

**Reschedule.** Spreading what is left over more payments closes the open slots (a `slot_closures` row records the price and
the charge that moved) and creates new slots at later positions. Nothing is edited and the total owed does not change.

**Consequences.** Off-days can only start today or later, so a past due date never moves and a late fee already charged is
never invalidated. A request that passes the monthly allowance needs a manager and a reason.

## ADR 6. Late fees: flat, capped three ways, with guardrails

**Decision.** A late fee is a flat amount charged once per missed payment after its grace days, capped per calendar month
and in total. A fee is not a payment slot, so a fee on a fee is not representable (and a trigger refuses it). The
assessment is a day-end job, idempotent per Nairobi date, and decided by the position at 00:00 Nairobi on the day after the
last grace day, not by when the job runs. Guardrails at agreement: a fee is at most 10 percent of one payment and all fees
together at most 5 percent of the cash price. The numbers are assumptions, not advice.

## ADR 7. Portfolio at risk by days late, from the oldest overdue payment

**Decision.** A contract's whole outstanding balance sits in the bucket of its oldest overdue payment (1 to 7, 8 to 30,
over 30 days). Collection rate against schedule is what was paid of what fell due in the last 30 days. Yield is finance
charge collected against finance charge due to date. All percentages are computed from integers to one decimal place.
These definitions are written in one place (`shared/risk.ts`) and in the dashboard text.

## ADR 8. Four eyes: a different person for every consequential step

**Decision.** An off-day or a reschedule is decided by someone other than whoever raised it. A default case moves one stage
at a time: one person proposes, a different manager approves, and the decision itself is proposed by one manager and approved
by a second. The rule is checked in the service and, separately, by a `CHECK (decided_by <> proposed_by)` on `approvals`.
Roles are enforced on the server for every route; the page only reads the same table to decide what to show.

## ADR 9. No tracking, no immobiliser, no repossession (a design decision, not an omission)

**Decision.** The product contains no location, no GPS, no engine cut-off and no recovery workflow, and there is a test
that no table or column could hold a position. A default case ends in a recorded decision and a notice a person delivers.

**Why.** A remote lock on a rider's livelihood is a safety and dignity risk (a bike that stops in traffic, a rider with no
income overnight). A rider's location is personal data this product has no need for and a real financier would carry
heavy data-protection obligations to hold. The financier's protection is a clear contract, honest arrears, papers kept in
date and a process with two people, not surveillance. Every notice says the financier does not track or lock the bike.

## ADR 10. Desk cash is first-class, and visible

**Decision.** The deposit is paid at the desk and mock M-Pesa prompts are capped at KES 1,000, so cash taken by an agent
is a real payment method (`desk`) with the agent's receipt-book number as its idempotency key, gapless receipt numbers,
and its own line on the manager's dashboard ("check against the bank").

**Why.** Pretending every shilling arrives by prompt would hide the largest insider-misuse risk. Making it visible is the
control; the residual risk (an agent records cash that was never received) is in `THREATS.md` with its mitigation.

## ADR 11. First load: the database engine is loaded after sign-in

**Decision.** The landing page and the sign-in form need no database, so the engine (the `sql.js` WebAssembly, the server
code and the seed) is a separate chunk fetched when sign-in begins. Measured: the first load is about 44 KB gzipped (43.5 KB measured)
(under the 300 KB budget); the first screen that needs data brings it to about 437 KB, of which the WebAssembly is 329 KB.
That second figure is over 300 KB and is recorded as a deviation in `ACCEPTANCE.md`, not hidden.

## ADR 12. Dependencies

Runtime: `hono` (routes) and `sql.js` (SQLite in the browser). Development: TypeScript, Vite, `tsx`, ESLint, Prettier,
`fast-check`, Playwright, axe, Lighthouse. No UI framework: the page is built from text nodes and attributes
(`h()` in `web/src/lib/dom.ts`), a lint rule forbids `innerHTML`, and the content policy forbids inline script and style.
`npm audit` and the licence check run in CI.

## ADR 13. Sessions and sign-in

PINs are 6 to 12 digits stored as salted PBKDF2-SHA256 (600,000 iterations, parameters stored with the hash). Five wrong
tries lock the account for 30 seconds, doubling to 15 minutes, with a dummy hash so an unknown name and a wrong PIN look the
same in message and in time. Sessions are server-side, expire after 12 hours and lock after 15 minutes without activity,
which matters on a shared agent phone. State changes need a same-origin request and a per-session CSRF token.

## What I would change with more time

1. **A real server.** The same code on a Cloudflare Worker with D1 (Pattern B) would give agents and managers one shared
   book across devices. The `Db` interface is the seam. PBKDF2 at 600,000 iterations would need a measured, lower value on a
   10 ms Worker.
2. **A real desk-cash control.** Today a manager reads a list and compares it with the bank. Better: a second person confirms
   each desk deposit, or the agent banks to a paybill and the match is automatic from the statement.
3. **Calendar-aware rest days.** Public holidays are not special. A template could carry a holiday list the same way it
   carries a rest weekday.
4. **Kiswahili.** All copy is in `web/src/strings.ts`, `Intl` formats numbers and dates, and layouts tolerate longer text, but
   the translation itself is not done.
5. **Receipt and notice delivery.** Messages are drafts. A real deployment needs an SMS provider, opt-in and an unsubscribe
   path, none of which is built.
6. **A bigger first screen budget.** A smaller SQLite build (or the platform's own database in a Worker) would remove the
   329 KB WebAssembly download that a static demo pays once.
