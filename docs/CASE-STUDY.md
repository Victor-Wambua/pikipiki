# Case study: Pikipiki

## Problem

A boda-boda rider buys a motorbike over a year or more by paying a small amount most days. The financier is a dealer, a SACCO or a
small lender. The failure today is specific: the balance is in an agent's notebook; a garage week is a verbal favour that is
forgotten, so the rider returns to arrears and fees for days they could not work; the rider cannot tell how much of what they
paid went to the bike and how much to fees; insurance and licence dates lapse; late fees are improvised; and a default is a phone
call with no record of who decided what. The rider loses days and trust; the financier loses visibility of its own book.

## Constraints

- A static demo with no hosting and no shared state, but the code a reviewer reads has to be the code a deployment would run.
- Money in whole shillings, no real money, no real personal data, and no secrets.
- A phone in sunlight, one hand, patchy data: the first screen has to be small and the main action large.
- The mock gateway's public key caps a prompt at KES 1,000, but a deposit is KES 22,500 and a weekly payment about KES 2,450.
- A flat disclosed charge only: no interest, and nothing that tracks, locks or recovers a bike.
- The brief's invariants have to be tests, not intentions.

## Key decisions and trade-offs

1. **Real server code in the browser** (ADR 1): the Hono routes and SQL run on SQLite compiled to WebAssembly, with the same files
   on Node in the tests. The cost is a 329 KB download, paid after sign-in so the first screen stays near 44 KB (ADR 11).
2. **A schedule is positions, dates are derived** (ADR 5). This was the decision that made the brief's central rule cheap: an
   approved off-day removes a date from a sequence, so the end date moves by exactly the number of off-days that were paying
   days, and nothing is rewritten in an append-only ledger. "Days to own" is then a function of what is unpaid, not a number
   anyone types.
3. **One allocation rule, price first inside a payment** (ADR 4). It answers the rider's actual question and gives yield an
   integer definition.
4. **Triggers as well as code** (ADR 2). A cap, a gapless number, a frozen agreement and "a different person approves" are all
   enforced by the database too; `verifyBooks` re-derives every invariant from the rows.
5. **Desk cash is a first-class payment method** (ADR 10), because pretending every shilling arrives by prompt would hide the
   biggest insider risk. It is visible to the manager and its receipt-book number is the idempotency key.
6. **Four eyes everywhere that matters** (ADR 8) and **no tracking by design** (ADR 9), with a test that no table or column could
   hold a position.

## What went wrong and how it was found

- **The first allocation test I wrote was wrong, not the code.** I asserted that when a slot already holds more than its price,
  a further payment is "price first, so paid plus the price part equals the price". A counterexample from the property run
  (`principal 1, charge 2, paid 2`) showed the invariant is "at least the price". The test, not the rule, was fixed.
- **My late-fee "reaches its cap" property was too strict**: with a monthly cap of KES 1 and a total cap of KES 401, 400 months
  yield KES 400, not 401. The property is now stated as `min(total cap, months x min(monthly cap, 31 x flat))`, which is what the
  rule actually promises.
- **A race I had only argued about.** Two agents confirming contracts on one bike at once both passed the quote check; the second
  was stopped only by a database trigger, with a raw error. A test written for it failed on the error type, so the service now
  re-checks inside the transaction and answers "that bike was just put on contract C0001".
- **The strict content policy caught my own code.** The portfolio meter set a `style` attribute; the end-to-end run's
  console-error check failed on the policy violation. It now sets the width through the CSS object model.
- **Layout bugs the unit tests could never see.** A status label overflowed at 320 px, a figure split across lines
  ("KES 510," over "1 Dec 2026"), the main button was 44 px instead of 48, the hero pushed the page 57 px sideways at 200 percent
  text, and a rider with 40 payments made a page 11,600 px tall. They were found by an axe run, a figure-wrap check at nine widths,
  and by looking at a full-page screenshot, and each is now a test or a rule.
- **A locator that matched too much.** "Approve" also matched "Do not approve" and the toast duplicated the live region in Firefox;
  these were test bugs, fixed by exact names and by scoping to the toast.

## Results

All figures are lab figures on the builder's Mac, not field data. Evidence is under `docs/evidence/`.

- 164 tests on `node:sqlite` and on `sql.js`; coverage 97.0 percent lines and 90.9 percent branches over `shared/` and `server/`.
- End-to-end flows pass in Chromium, Firefox and WebKit; layout at nine widths in light and dark with no horizontal scroll and no
  split figure; axe found no violation of any impact across 80 runs (20 views, two widths, two themes).
- Landing first load 43.5 KB gzipped, shell JavaScript 36.8 KB; Lighthouse (mobile profile) 100 / 100 / 100 / 100; LCP 0.63 s,
  CLS 0 and INP 80 ms on the throttled profile (4x CPU, Slow 4G). After sign-in the engine brings the page to 437 KB gzipped,
  over the 300 KB budget, recorded as a deviation.
- Not measured: anything on a real phone, any screen reader, any real rider. The time to pay and the understanding of "days to
  own" are hypotheses (PRODUCT section 7).

## What I would do next

A shared server (the `Db` interface is the seam) so an agent and a manager see one book; a second-person confirmation of desk cash
or a bank-statement match; a rider with more than one contract; a holiday calendar; Kiswahili; and, most useful, an afternoon with
two real collection agents to test the assumption that they would record cash in the app rather than a notebook (PRODUCT A5).
