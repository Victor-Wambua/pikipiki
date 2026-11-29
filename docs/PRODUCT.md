# Product definition: Pikipiki

Written before the code. Where this document and the code disagree, the code is wrong or this file needs a change
with a reason in [DECISIONS.md](DECISIONS.md). Nothing here has been validated with real riders, agents or
financiers; every such statement is marked **assumption**. All people, plates, phone numbers and amounts in the demo
are invented.

## 1. Problem

Motorbike taxis (boda-boda) are often bought on lease-to-own terms from a dealer, a SACCO or a small lender. The
rider pays a deposit, then a small amount most days, until the bike is theirs. What goes wrong today:

- **The balance lives in a collection agent's notebook.** The rider cannot tell how much of what they paid went to
  the bike and how much to fees, or how many days are left. The financier cannot tell, without phoning the agent,
  which contracts are behind.
- **Rain days and repair days are argued about.** A bike in the garage for a week is a verbal favour that is
  forgotten; the rider returns to find arrears and fees for days they could not work.
- **Papers lapse.** Insurance, inspection and licence dates are missed, and a bike with no insurance is a risk to the
  rider and to the financier's asset.
- **Late fees are improvised**, sometimes compounding, sometimes waived by whoever is in a good mood.
- **Default is a phone call and a threat**, with no record of who decided what, and no committee trail.

## 2. Users and context

| Who                                                   | Device and context                                                                | Needs                                                                                              |
| ----------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| **Rider** (English and Kiswahili)                     | Cheap Android phone in sunlight, one hand, data bundles, pays small amounts daily | How many days until the bike is mine, pay by prompt, a receipt, report a garage week               |
| **Collections agent** (works for the financier)       | Phone on a motorbike or at the stage; patchy data                                 | Who to call today, last contact, promises, approve off-days, take a deposit at the desk            |
| **Financier manager or SACCO treasurer**              | Phone and laptop                                                                  | Portfolio in buckets, collection rate, yield, papers expiring, decisions that need a second person |
| **Credit committee member or auditor** (read only)    | Laptop                                                                            | The same figures and the record, without the power to change anything                              |

Situation of use: a counter (agree a contract with the rider present), the roadside (a rider pays a day's amount),
the agent's call list on Monday, the manager's portfolio view. Power cuts, shared phones and lost data are normal,
so the app opens offline after the first visit and never loses a payment the gateway confirmed.

## 3. Jobs to be done

1. When a rider cannot pay cash for a bike, I want to agree a deposit, a daily amount and a final date they can see
   and understand, so we do not argue later.
2. When it is a payday-or-not day, I want to pay by M-Pesa prompt and see exactly how many days are left.
3. When my bike is in the garage, I want that recorded and approved, so I do not come back to arrears.
4. When a rider falls behind, I want the same fair, capped rule applied to everyone, so I can defend it.
5. When I look at the book on Monday, I want to know who is behind, how much is at risk and which papers are about to
   lapse.
6. When a contract may have to be treated as defaulted, I want every step to need a recorded human decision, with a
   second person for the last one, so no one person can close a rider's contract.

## 4. Core flows

Each flow lists the happy path and the failures designed for first.

### F1. Set up (manager)

Financier details, bike models and cash prices, contract templates (deposit percent, flat finance charge in
shillings, number of payments, daily or weekly, rest day, grace days, late fee with per-month and total caps,
off-days allowed per month), riders (synthetic), bikes. _Failures:_ a duplicate rider phone is refused and names the
existing rider; a late-fee cap above the guardrail is refused with the reason; a price with cents is refused beside
the field.

### F2. Create a contract with the rider present (agent)

Pick rider, bike model and template. Before anything is agreed the screen shows, in plain words: **cash price,
deposit, the flat finance charge as one shilling amount, total to pay, the daily amount, the expected final date,
the off-day rule, grace days and the late fee with its caps**. The rider types their own phone number to confirm; the
agreement text is stored with a hash of exactly what was shown. The agreed contract is never edited, only versioned.
_Failures:_ terms changed between quote and confirm (hash mismatch, nothing created); wrong phone typed (refused);
double tap on Confirm (same idempotency key, one contract); a bike already on another live contract (refused by the
database as well as the service); two agents confirming at once (second is refused).

### F3. Pay by prompt (rider, or agent for the rider)

Enter an amount: a day, several days ahead, or a part day. A prompt goes to the rider's phone. The screen says
**confirming** until the gateway has verified the result (10 to 30 seconds), never "paid" early. A payment is
allocated by one fixed rule: **late fees first, then the oldest day owed, then days ahead in date order**. The
receipt shows how much went to the bike, to the finance charge and to late fees, the new balance and **days to
own**. _Failures:_ prompt cancelled, wrong PIN, timeout (nothing recorded, try again); late or flagged success
(exceptions queue, never auto-applied); the same success twice (recorded once); reload mid-payment (resumes); gateway
unreachable (same idempotency key on retry); a payment arriving after the contract is complete (held as a credit and
queued for a manager); a payment at the Nairobi day boundary (on time if before 00:00 Nairobi).

A **deposit** and any cash handed to an agent is recorded at the desk with the agent's own receipt-book number and is
visible to the manager as desk-recorded cash. It is not an M-Pesa prompt and the mock key caps a prompt at KES 1,000.

### F4. Off days and breakdowns

A rider reports "bike in the garage", "sick" or "family" with dates (today or later). An agent approves or rejects
(a different person from whoever raised it). Approved off-days move the expected end date by exactly their number and
never create arrears; the number allowed per month is a contract rule and is shown. A request that would pass the
monthly allowance can only be approved by a manager, who must give a reason.

### F5. Compliance dates

Insurance, inspection and licence expiry per bike. A **papers expiring** list (30 days) with reminder drafts
(simulated, never sent). A lapsed insurance date flags the contract for an officer in the exceptions queue until a
newer date is recorded.

### F6. Arrears and follow-up

Ageing buckets (1 to 7, 8 to 30, over 30 days late), a call list with the last contact note, **promises to pay** (a
record, not money; it never changes a balance), reschedule requests approved by a **different person** from whoever
raised them.

### F7. Default process

Stages: reminder, formal notice, committee review, decision. Each move to the next stage is proposed by one person
and **approved by a different person**; the decision (restructure, withdraw, or treat as defaulted) is proposed by a
manager and approved by a **second manager**. The app records every step and produces the notices. **It never
recovers, locks or tracks the bike.**

### F8. Completion

When the balance is zero the contract closes and an **ownership-transfer note** (numbered, printable) is issued. It
says what the financier recorded; the logbook transfer at the registry is a separate legal step this app does not do.

### F9. Portfolio dashboard

Contracts active, collected today, this week and this month, collection rate against schedule, portfolio at risk in
buckets, yield (finance charges collected against due), riders at risk, off-days used, papers expiring, exceptions
needing a person, desk-recorded cash.

## 5. Scope and non-goals

In scope: the flows above, four roles, a double-entry journal, an audit log, a labelled demo clock, a demo that runs
per visitor in the browser with a **Reset demo** control.

**Non-goals, and why:**

- **No tracking, no immobiliser, no repossession.** No GPS, no engine cut-off, no location data, no photos, no
  "recover the bike" workflow. A default case ends in a recorded decision and a notice a person delivers. Why: a remote
  lock on a rider's livelihood is a safety and dignity risk, and the rider's location is data this product has no need
  for. See DECISIONS ADR 9.
- **No interest.** The only extra cost is one flat finance charge in shillings, shown up front, never compounding.
  A business that lends money or charges interest may fall under digital-credit or banking regulation; a lease-to-own
  contract may be treated differently from a loan. This app is not legal advice; confirm with a professional.
- No credit scoring, no credit-bureau reporting.
- No real SMS (reminders are drafts), no real money, no real personal data, no ID numbers.
- No multi-financier, no inventory, no logbook or registry integration, no insurance purchase.
- No production claim: a real financier needs its own till or paybill through Daraja Go Live.

## 6. Assumptions and risks (all unvalidated)

| #   | Assumption                                                                                         | How I would validate it                                              |
| --- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| A1  | Riders prefer to see "days to own" rather than a money balance                                     | Show both to ten riders; ask which they check first                  |
| A2  | A flat shilling finance charge is easier to accept than a percentage                               | Ask riders and agents to rank three disclosure formats               |
| A3  | A garage week is the most common reason for a dispute about days                                   | Sit with two agents for a week; log every dispute                    |
| A4  | A rest day and a monthly off-day allowance matches how riders really work                          | Ask fifty riders how many days a month they do not ride              |
| A5  | Agents will record a cash payment in the app rather than keep a notebook                           | Watch a week of collections with both                                |
| A6  | A typed phone number is enough proof of agreement for the financier's purposes                     | Ask a lawyer; likely not enough in a dispute                         |
| A7  | The flat per-day late fee with a small monthly cap is seen as fairer than an improvised one        | Ask riders and agents to compare                                     |
| R1  | Risk: an agent records cash that was never received (insider misuse)                               | Desk cash is listed for the manager; reconcile against the bank      |
| R2  | Risk: a lease contract becomes a debt trap                                                         | Caps are mandatory; every default step needs two people             |
| R3  | Risk: the app is read as legal advice on whether the contract is a loan                            | Say plainly that it is not                                           |

## 7. Success measures (hypotheses, not results)

- Time for an agent to create a contract from the rider's arrival at the counter: under 3 minutes (H1).
- A rider's time from opening the app to a confirmed payment: under 60 seconds including the prompt (H2).
- Share of due days paid on or before the grace period: "collection rate against schedule" (H3).
- Arguments about "how many days are left": zero, because the figure is derived from the schedule (H4).
- Manager time to answer "how many contracts are over 30 days late?": under 15 seconds (H5).

## 8. Regulatory and ethical notes

- **Data Protection Act 2019.** Collect the minimum: a name, a phone number held as a keyed hash plus a masked copy, a
  number plate once registered. No ID numbers, no photos, no location. A real financier is a data controller and needs
  the rider's consent, a stated retention period, a way to export and delete, and likely registration with the Data
  Protection Commissioner. Retention and deletion for this demo are in [OPERATIONS.md](OPERATIONS.md). Not legal advice;
  confirm with a professional.
- **Fair treatment of people in difficulty.** Fees are flat, capped and disclosed before agreement; off-days are
  approved, not argued; no default step is taken by one person; no notice threatens anything the financier is not
  entitled to do; no tracking.
- **Not a lender.** See non-goals. Whether a lease-to-own contract is a regulated credit product is a legal question.
- **Tax and accounting.** The journal is the financier's own record; it is not tax or accounting advice.
