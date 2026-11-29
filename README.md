# Pikipiki

Boda-boda lease-to-own repayments: a rider pays a small amount most days by M-Pesa prompt, always sees how many days are left until the bike is theirs, and the financier sees every contract, who is behind and which papers are about to lapse.

**[Live demo](https://victor-wambua.github.io/pikipiki/) | [Source](https://github.com/Victor-Wambua/pikipiki) | [Case study](docs/CASE-STUDY.md)** · [Decisions](docs/DECISIONS.md) · [Acceptance](docs/ACCEPTANCE.md) · [UX review](docs/UX-REVIEW.md) · [Threats](docs/THREATS.md)

| Rider, phone                                        | Agent, phone                                       | Manager, desktop                                        |
| --------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------- |
| ![Rider](docs/screenshots/rider-juma-390-light.png) | ![Call list](docs/screenshots/calls-390-light.png) | ![Portfolio](docs/screenshots/dashboard-1440-light.png) |

All people, plates, phone numbers and amounts are invented. No real money moves. It is a portfolio demo, not any financier's system, and it is not legal advice.

## What it is and who it is for

Motorbike taxis are often bought on lease-to-own terms from a dealer, a SACCO or a small lender. The rider pays a deposit, then a small amount most days. Today the balance lives in an agent's notebook, a garage week is a verbal favour, papers lapse, late fees are improvised and a default is a phone call. Pikipiki gives:

- **The rider** the one number they care about (**days to own**, derived from the schedule, never typed), one tap to pay, a receipt that says how much went to the bike, how much to the finance charge and how much to late fees, and a way to report a garage week.
- **The collections agent** a call list worst first with the last contact and what was promised (a promise is a record, not money), desk receipts for cash, approvals for off-days, and every bike's papers.
- **The manager and committee** collected today, week and month, collection rate against schedule, portfolio at risk in buckets, yield, papers, and a default process where every step needs two people. **Auditors** read the same figures and change nothing.

It deliberately has **no tracking, no immobiliser and no repossession**, charges **no interest** (one flat finance charge in shillings, shown before anything is agreed), and does no credit scoring. See [Decisions](docs/DECISIONS.md), ADR 3 and ADR 9.

## How it works

```
 browser (static page, GitHub Pages)
 ┌──────────────────────────────────────────────────────────────────────────┐
 │ web/  hash-routed screens built with h() (text nodes only, no framework) │
 │        │ fetch('/api/*')                                                 │
 │        ▼                                                                 │
 │ server/app.ts  Hono routes: roles on every route, CSRF, idempotency      │
 │        │                                                                 │
 │ server/domain  contracts · ledger · requests · day job · defaults · …    │
 │        │            uses ▼                                               │
 │ shared/  pure rules: schedule · off-days · allocation · late fee · risk  │
 │        │                                                                 │
 │ server/db  one Db interface → sql.js (WebAssembly SQLite) in the browser,│
 │            node:sqlite in the tests; file kept in IndexedDB              │
 │                                                                          │
 │ server/gateway  M-Pesa gateway client ──► in-browser simulator (default) │
 │                                         ├► mock gateway (opt-in)         │
 │                                         └► Safaricom sandbox (opt-in)    │
 └──────────────────────────────────────────────────────────────────────────┘
```

The same server files run on Node in the tests and the same tests run again on `sql.js` (`npm run test:sqljs`).

**The main flow.** An agent picks a rider, a bike and a template. The server computes the terms (the client sends ids only) and the screen shows the agreement in plain words with a hash of exactly what was shown. The rider types their own phone number to confirm; the contract is created with its schedule (a deposit and N payments), a journal entry and a version. The rider pays by prompt: the request and its idempotency key are saved before the gateway is called; the screen says "confirming" until the gateway says `succeeded`; the payment is then recorded once (keyed by the gateway payment id), allocated (late fees, then the oldest day owed, then days ahead), receipted with a gapless number and journaled, and the days to own are recomputed from the schedule.

## Run it locally

```bash
npm ci
npm run dev        # the demo at http://localhost:5612
npm run check      # format, lint, types, tests
```

Node 22.13 or newer. These commands were run to produce the figures below.

## Tests and how to run them

```bash
npm test                      # unit, property and integration tests on node:sqlite
npm run test:sqljs            # the same tests on the browser's SQLite build
npm run test:coverage:enforce # fails under 95 % lines or 90 % branches
npx playwright install chromium firefox webkit
npm run test:e2e              # browser flows, layout at 9 widths, axe, keyboard, security
npm run screenshots           # docs/screenshots (light and dark, 4 to 9 widths per view)
npm run measure && npm run lighthouse   # after npm run build && npm run preview
```

If Playwright's bundled Chromium does not match, set `CHROME_PATH` to a Chrome for Testing binary. CI and the tests never call a live gateway; the network is blocked in them.

## What is verified, and what is not

Labels: **script** (a command or CI job), **browser** (viewed or driven in a real browser by the builder), **not verified**. The full table with evidence is [`docs/ACCEPTANCE.md`](docs/ACCEPTANCE.md).

| Claim                                                                                                     | Evidence                                                                                            | Label            |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------- |
| Schedule, off-day shift, allocation and fee-cap rules hold for any input                                  | property tests (`tests/schedule.test.ts`, `allocation.test.ts`, `lateFee.test.ts`), 1,000 runs each | script           |
| 162 tests pass on `node:sqlite` and on `sql.js`; coverage 97.0 % lines, 90.9 % branches                   | `npm test`, `npm run test:sqljs`, `docs/evidence/coverage.txt`                                      | script           |
| The money rows cannot be edited, over-allocated, over-fee'd or double-booked                              | database triggers, `tests/payments.test.ts`, `tests/contracts.test.ts`                              | script           |
| Every default step needs a different person; the decision needs a second manager                          | `tests/defaults.test.ts`, `e2e/flows.spec.ts`                                                       | script           |
| Rider, agent, manager and auditor flows work in Chromium, Firefox and WebKit                              | `npm run test:e2e`                                                                                  | script           |
| No horizontal scroll and no figure breaks across lines at 320, 360, 390, 412, 768, 1024, 1280, 1440, 1920 | `e2e/responsive.spec.ts`                                                                            | script           |
| axe: zero serious or critical issues on 20 views at 320 and 1440, light and dark                          | `docs/evidence/axe-results.json`                                                                    | script           |
| Landing first load 43.5 KB gzipped; shell JavaScript 36.8 KB; Lighthouse mobile 100 / 100 / 100 / 100     | `docs/evidence/performance.json`, `lighthouse-mobile.json`                                          | script (lab)     |
| After sign-in the database engine adds the total to about 437 KB gzipped (over the 300 KB budget)         | recorded as a deviation, ACCEPTANCE F1                                                              | script (lab)     |
| A real Android phone, a tablet, VoiceOver, TalkBack, NVDA                                                 | not run by the builder                                                                              | **not verified** |
| A real prompt to a real phone through the Safaricom sandbox                                               | not run by the builder; the owner's checklist covers it                                             | **not verified** |

## Failure modes

| What happens                                               | What the product does                                                                                                                             | Test                                                       |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| The network drops mid-payment                              | The request row and its key are already saved; a retry with the same key reaches the same gateway payment; the screen resumes after a reload      | `tests/payRequests.test.ts`                                |
| The gateway is slow                                        | "Confirming" with a back-off poll that pauses when the tab is hidden and honours `Retry-After`; nothing is marked paid                            | `tests/payRequests.test.ts`, `e2e/flows.spec.ts`           |
| The callback never arrives                                 | The prompt times out, nothing is recorded, the rider may try again                                                                                | `tests/payRequests.test.ts`                                |
| The callback arrives twice                                 | Recorded once, by gateway payment id and M-Pesa receipt                                                                                           | `tests/payRequests.test.ts`                                |
| The callback arrives late, even after the contract is paid | Never applied automatically: it goes to "To decide"; a manager applies it (an overpayment becomes a held credit) or dismisses it                  | `tests/payRequests.test.ts`                                |
| The browser reloads mid-payment                            | The pending request is listed and carries on to paid                                                                                              | `tests/payRequests.test.ts`                                |
| Double tap on Pay                                          | One request, one gateway payment (one idempotency key per distinct body; the button is disabled while sending)                                    | `tests/http.test.ts`                                       |
| Two agents act at once on one bike                         | Exactly one contract is created; the other is told the bike was just taken; a trigger backs the service check                                     | `tests/failureModes.test.ts`                               |
| A payment at the Nairobi day boundary                      | On time at 23:59 on the last grace day, a late fee from 00:00 the next day; the day job looks at the position at the cut-off, not at when it runs | `tests/payments.test.ts`, `tests/day.test.ts`              |
| Paying ahead across an off-day                             | Days ahead are paid in date order; the off-day only moves dates                                                                                   | `tests/failureModes.test.ts`                               |
| An overpayment at the end of the contract                  | Held as a visible credit, raised to a manager, handed back and recorded                                                                           | `tests/payments.test.ts`                                   |
| A bike is swapped mid-contract                             | A new contract version; same model only; the old bike is freed; the schedule does not change                                                      | `tests/contracts.test.ts`                                  |
| Insurance lapses                                           | An exception is raised once for that date and closes itself when a new date is recorded                                                           | `tests/followup.test.ts`                                   |
| Storage is full or blocked                                 | A failing write rolls the whole payment back; in the browser, "this browser is not saving the demo" is shown and the demo continues in memory     | `tests/failureModes.test.ts`, `web/src/runtime/storage.ts` |
| The clock is wrong                                         | Business time is injected everywhere; the demo clock only moves forward by whole days, is bounded and labelled                                    | `tests/failureModes.test.ts`                               |
| A rider tries to read another rider's contract             | The same "not found" as for an id that does not exist                                                                                             | `tests/http.test.ts`                                       |

## Limits and non-goals

A static demo with per-visitor state (use **Reset demo** under Details). The rider's phone number is typed to confirm, which is weak evidence in a dispute. Desk cash depends on an agent's honesty and a manager's reconciliation. Messages are drafts: no SMS exists. Kiswahili is not translated. Holidays are not special days. A real deployment needs a till or paybill through Daraja Go Live, a data-protection programme and legal review of whether a lease-to-own contract is a regulated credit product; none of that is here (see [OPERATIONS](docs/OPERATIONS.md)). No tracking, immobiliser, repossession workflow, credit scoring, interest, real SMS or real money, by design.

## Roadmap

A shared server (Pattern B) so agents and managers share one book; a second-person confirmation of desk cash; Kiswahili; a holiday calendar; delivery of drafted messages. See [DECISIONS](docs/DECISIONS.md), "What I would change".

## Licence

MIT. See [LICENSE](LICENSE). Contributions: [CONTRIBUTING](CONTRIBUTING.md). Security: [SECURITY](SECURITY.md).
