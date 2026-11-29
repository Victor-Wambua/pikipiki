# UX review

Written by the builder, from the screens in [`screenshots/`](screenshots/) and the browser runs listed in
[ACCEPTANCE.md](ACCEPTANCE.md). It is a self-review: the lead's independent pass is recorded separately, and no real rider or
agent has used this. Where a finding was fixed during the build, it says what the browser showed.

## 1. Nielsen's ten heuristics

| #   | Heuristic                           | Where it is met, or violated                                                                                                                                                                                                                                                               |
| --- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Visibility of system status         | The pay panel says "Sending", then "Confirming with M-Pesa", then "Paid", is announced to screen readers and scrolled into view; the days-to-own figure and balance on the same screen update when it is paid. The demo clock is labelled on every screen while ahead.                     |
| 2   | Match between system and real world | "Days to own", "garage week", "desk cash", "papers expiring", "to be up to date". No finance jargon: one flat finance charge, never "APR". Dates as "Tue 12 Oct 2027", amounts as "KES 1,250".                                                                                             |
| 3   | User control and freedom            | Every dialog has Cancel and Escape; a quote can be changed before the rider confirms; nothing is created until the rider's number is typed. Destructive steps (cancel a contract) are manager-only and say what they do. There is no undo for money, by design: a correction is a new row. |
| 4   | Consistency and standards           | One set of buttons (primary, quiet, danger), one table pattern that becomes cards on a phone, one status marker (a shape and a word), one layout for every screen.                                                                                                                         |
| 5   | Error prevention                    | An over-cap amount is refused beside the field with what to do; a second prompt cannot start while one is waiting; the same Pay press twice makes one payment; a phone that does not match is refused; the off-day form shows how many days would move before it is sent.                  |
| 6   | Recognition rather than recall      | The next payment, what is owed and the days left are on the first screen; the call list shows the last contact and promise on the row; the quick amounts on the pay form are named ("Today's payment KES 510").                                                                            |
| 7   | Flexibility and efficiency          | Quick amounts, search on the contract list, the call list ordered worst first, a one-tap "Pay now" on a phone. Keyboard: the whole rider payment works from the keyboard (`e2e/keyboard.spec.ts`).                                                                                         |
| 8   | Aesthetic and minimalist design     | One figure leads each screen. Older payments sit behind "Earlier payments", the schedule shows seven days and a control for the rest, terms and agreement are folded. The first version listed 40 payments as cards (11,600 px on a phone); that was collapsed.                            |
| 9   | Help users recognise and recover    | Errors say what happened and what to do, next to the field ("The mock gateway takes up to KES 1,000 a payment. Pay part now and the rest in another prompt, or use the simulator."). A held payment says why and what a person should check.                                               |
| 10  | Help and documentation              | "Try this" in the demo banner, the hint under each field, a plain agreement that explains the order money is applied, and this repository's docs. No tooltips: everything is visible text.                                                                                                 |

## 2. Task success and steps counted

Steps are taps or fields from the signed-in start screen of that role, on a phone.

| Flow                                                                           | Steps | Notes                                                                                                                              |
| ------------------------------------------------------------------------------ | ----- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Rider pays today's payment by prompt                                           | 3     | Pay now, type the phone number (the amount is already today's payment), Send the prompt. Then wait; no further step.               |
| Rider reports a garage week                                                    | 4     | Report off-days, first day, last day, Send. The form shows how many paying days will move before it is sent.                       |
| Agent makes a contract and records the deposit                                 | 9     | New contract, rider, bike, template, Show the agreement, rider types number, Agree, Record cash, amount is filled, receipt number. |
| Agent approves an off-day                                                      | 3     | Requests, Approve, note and confirm.                                                                                               |
| Manager reads the portfolio                                                    | 0     | It is the first screen after sign-in.                                                                                              |
| Default case from open to a waiting decision (needs two managers and an agent) | 11    | The count is the cost of two-person control; each step is one dialog.                                                              |

Time to complete is **a hypothesis, not a measurement**: the rider payment should take under a minute including the prompt
(PRODUCT H2). Nobody has timed it. The scripted run takes about 10 seconds because the simulator answers in 4 seconds.

## 3. States

| State                       | Where                                                                                     | Screenshot                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| First use, no contract      | A rider with no contract sees a plain sentence and who makes one                          | `screenshots/state-first-use-no-contract-390-light.png`                  |
| Empty                       | An empty call list, no cases, nothing to decide: one sentence that says what will fill it | `screenshots/calls-390-light.png`, `cases-390-light.png`                 |
| Loading                     | The landing page paints at once; the engine loads after sign-in and sign-in waits for it  | measured in ACCEPTANCE F1                                                |
| Error                       | Form errors next to the field, with a summary and focus on the first problem              | `screenshots/state-form-error-390-light.png`                             |
| Offline                     | The service worker serves the app; the pay form says it needs a connection                | ACCEPTANCE D7                                                            |
| Confirming, success         | The pay panel                                                                             | `screenshots/state-confirming-390-light.png`, `state-paid-390-light.png` |
| Partial                     | A part-paid day is "Part paid"; a payment that clears some days says how many             | contract screens                                                         |
| Many items                  | 300 payments: seven days shown, the rest behind a control; older receipts folded          | `screenshots/rider-juma-390-light.png`                                   |
| Long text                   | Layouts tolerate text about 40 percent longer; 200 percent text size tested               | `e2e/responsive.spec.ts`                                                 |
| Session expiry              | "You were signed out after a few minutes of no activity. Sign in again."                  | `tests/http.test.ts`                                                     |
| Waiting for a second person | A default step waits, names who proposed it and says they cannot approve it               | `screenshots/cases-390-dark.png`                                         |
| Demo clock ahead            | A banner on every screen with the demo date                                               | `screenshots/state-demo-clock-390-light.png`                             |
| Dialog                      | Off-days with its live preview                                                            | `screenshots/state-off-days-dialog-390-light.png`                        |

Not designed: a screen for a rider with two contracts (the rider screen opens the first), and a bank-statement match for desk cash.

## 4. Content design

Plain, short, concrete; one voice; no exclamation marks; no "seamless", "powerful" or "effortless". Errors say what happened and
what to do, next to the field. Amounts are `KES 1,250` with tabular figures and never break across lines (a test checks 180 views).
Dates are Nairobi time and unambiguous ("Tue 12 Oct 2027"; a time is "14:32 EAT"). "Days to own" is explained once: "If you pay
every paying day from now." Words used consistently: payment (not instalment), paying day, off-day, desk cash, finance charge.

## 5. Forms

Visible labels on every field; hints under labels; inline validation on blur and on submit; input is kept on error; focus moves
to the first invalid field; no placeholder-as-label; sensible defaults (today's payment as the amount, today as the first
off-day); nothing is asked that is not used (a rider has a name and a phone; a bike a model and a plate once issued). `inputmode`,
`autocomplete` and `enterkeyhint` are set (numeric keypad for amounts, `tel` for phones). Double submit is impossible: the button
is disabled while saving and the request carries one idempotency key per distinct body.

## 6. Feedback and safety

Every action is acknowledged: a toast and a live-region message. Consequential steps say what they do before they do it (the
agreement text, the off-day preview, "approving moves the dates"). A payment is never "Paid" until the server says it is recorded.
The sandbox needs an acknowledgement that is not remembered.

## 7. Information hierarchy

The rider's first screen is days to own, set at 3.5 to 6 rem, then balance, what is needed to be up to date, the next payment and a
primary Pay now. The agent's first screen is the call list, worst first. The manager's is the portfolio, in a figures grid with
portfolio at risk as a table. Secondary actions (statement, agreement, versions) are folded or quiet. Tokens come from one CSS file
(`web/src/styles/tokens.css`): a type scale, a spacing scale, hairline rules.

## 8. Not template-made

Checklist from the quality bar. No centred gradient hero (the first screen is a ledger-like figure on hairlines); no row of three
identical rounded cards (the landing columns are plain text blocks with headings, the portfolio is a figures grid with a real
table); no pill badges everywhere (status is a shape plus a word, in tables and rows only); no emoji or dingbats; no soft shadow on
anything; no stock icon row (there are no icons: words are the interface); no purple-to-blue gradient. A point of view: a log-book
and road-paint palette (chalk, asphalt, one safety orange), one serif display face and one system text face, tabular figures,
real tables for data, the day-by-day state of a payment shown with a word on every row.

## 9. Accessibility in the review, and internationalisation

axe: zero serious or critical on every view at 320 and 1440 in both themes (ACCEPTANCE A1). Keyboard-only walkthroughs of the
rider payment, a dialog and a form error are scripted (A2). Contrast is computed for 33 pairs in both themes (A3). Screen readers
were not run (A4, with a script for the owner). All copy is in `web/src/strings.ts`; numbers, currency and dates use `Intl` with
`en-KE`; layouts were tested at 200 percent text.

## 10. Findings from the browser, fixed during the build

1. The portfolio meter used a style attribute, which the strict content policy blocked. Fixed with the CSS object model; found by
   the console-error check in the end-to-end run.
2. A status label ("Expiring soon, in 12 days") overflowed at 320 px and made a table scrollable without a focusable region (axe,
   serious). Status text now wraps.
3. "Next payment: KES 510, 1 Dec 2026" split a figure across lines at 320 px. Each figure is now a non-breaking unit.
4. The main button was 44 px tall; a one-handed rider screen needs 48. Raised.
5. At 200 percent text the hero and a section header pushed the page 11 to 57 px sideways. They now wrap.
6. A rider with 40 payments made a page 11,600 px tall on a phone. Older payments are now behind a control.

## 11. Known gaps

No real user has been observed. The guided path has seven steps; step 1 is long. A screen for a rider with more than one contract
is not designed. Kiswahili is not translated. The lead's pass at 390, 768 and 1440 is pending.
