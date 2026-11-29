# Threat model (STRIDE-lite)

Scope: the app as a real deployment would run it (server code, SQLite, gateway) and as the demo runs it (the same code in
the page). The demo has no secrets and no real money; where the demo differs, it says so.

## Assets

1. The money record: payments, allocations, late fees, waivers, credits, the journal, receipts.
2. The agreed terms of each contract (what the rider saw and typed) and its approved changes.
3. Rider identity: a name, a masked phone number, a phone hash, a number plate. Nothing else is collected.
4. The record of decisions: approvals, default cases, the audit log.
5. Staff credentials and sessions.
6. Gateway access (a secret key in a real deployment; the public demo key in the demo).

## Actors

Rider; collections agent; manager; auditor; a hostile outsider with a link; a curious rider with DevTools; a dishonest
insider (agent or manager); the gateway or the network misbehaving.

## Abuse cases and mitigations

| #   | Abuse                                                                                                                   | Mitigation                                                                                                                                                                                                                                          | Proof                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| T1  | **Replayed callback / duplicate success** credits twice                                                                 | Recording is keyed by the gateway payment id (`UNIQUE source_ref`), the M-Pesa receipt and the desk number; polling is idempotent                                                                                                                   | `tests/payRequests.test.ts`, `tests/payments.test.ts`                    |
| T2  | **Double submit** (double tap, retry after a timeout)                                                                   | `Idempotency-Key` on every create; the pay request row and its key are committed before the gateway is called; one request in flight per contract                                                                                                   | `tests/http.test.ts`, `tests/payRequests.test.ts`                        |
| T3  | **Race on one resource** (two agents confirm contracts on the same bike, two prompts on one contract)                   | `BEGIN IMMEDIATE` transactions; a trigger refuses a bike on two live contracts; a unique open default case per contract; one request in flight                                                                                                      | `tests/failureModes.test.ts`, `tests/contracts.test.ts`                  |
| T4  | **Tampered amounts** (the client sends another price, deposit, charge or payment amount)                                | The client sends ids only; the server computes the terms; the agreement hash binds what was shown; the gateway's amount and reference are compared; a sandbox charge is a fixed KES 1                                                               | `tests/contracts.test.ts`, `tests/payRequests.test.ts`                   |
| T5  | **Enumeration** of contracts or riders                                                                                  | A rider is scoped to their own contracts on every read; an id that is not theirs answers exactly like one that does not exist; sign-in answers the same for an unknown name and a wrong PIN                                                         | `tests/http.test.ts`                                                     |
| T6  | **Rate-limit evasion** on sign-in                                                                                       | Five failures lock the account, doubling to 15 minutes; a dummy hash on unknown names so timing does not reveal them                                                                                                                                | `tests/http.test.ts`                                                     |
| T7  | **Insider misuse**: an agent waives a fee, approves their own request, defaults a contract, edits a price after signing | Waive, swap, cancel, reschedule and every default approval are manager-only on the server; a request is decided by a different person (service and a `CHECK` in the database); agreed terms are frozen by a trigger; everything is in the audit log | `tests/http.test.ts`, `tests/requests.test.ts`, `tests/defaults.test.ts` |
| T8  | **Late-fee abuse** (a fee on a fee, a fee above its caps, a fee on an off-day, a second fee on one payment)             | A pure cap function with property tests; triggers on the flat amount, the monthly cap and the total cap; `UNIQUE (slot_id)`; a fee can only be charged on a payment slot; guardrails at agreement                                                   | `tests/lateFee.test.ts`, `tests/payments.test.ts`                        |
| T9  | **Marked paid on a callback alone**                                                                                     | Only `succeeded` in the gateway's own payment object records money; a mismatched amount or reference becomes `needs_review`                                                                                                                         | `tests/payRequests.test.ts`                                              |
| T10 | **Late or unclear success** applied automatically                                                                       | It goes to the exceptions queue and a manager applies or dismisses it with a note; applying is idempotent                                                                                                                                           | `tests/payRequests.test.ts`                                              |
| T11 | **Desk cash recorded that was never received** (insider)                                                                | The agent's receipt-book number is the idempotency key and is unique; every desk receipt has a gapless number and is listed on the manager's dashboard to check against the bank; audit log names the agent. **Residual:** see below                | `tests/payments.test.ts`, `tests/seed.test.ts`                           |
| T12 | **One person closes a rider's contract** (a default decided by one hand)                                                | A case moves one stage at a time; each step is proposed by one person and approved by a different manager; the decision is proposed by one manager and approved by a second; the database refuses a self-approval                                   | `tests/defaults.test.ts`, `e2e/flows.spec.ts`                            |
| T13 | **A tracking or recovery feature creeping in**                                                                          | There is no location, no immobiliser and no repossession workflow by design (ADR 9); a test fails if any table or column could hold a position or a recovery                                                                                        | `tests/defaults.test.ts`                                                 |
| T14 | **Stored XSS** via a rider's name                                                                                       | No `innerHTML` anywhere (lint rule); text nodes only; a content policy with no inline script or style                                                                                                                                               | `eslint.config.js`, `e2e/security.spec.ts`                               |
| T15 | **CSRF** on a state change                                                                                              | Same-origin check on `Origin`, a per-session CSRF token header, a `SameSite=Strict` cookie                                                                                                                                                          | `tests/http.test.ts`                                                     |
| T16 | **Session theft on a shared agent phone**                                                                               | Idle lock after 15 minutes, a session never lasts more than 12 hours, sign-out deletes the server session                                                                                                                                           | `tests/http.test.ts`                                                     |
| T17 | **Clock abuse**: moving the demo clock to dodge fees or fake collections                                                | The demo clock exists only in demo mode, moves forward by whole days only, is bounded, is labelled on every screen while ahead and is in the audit log                                                                                              | `tests/failureModes.test.ts`, `e2e/flows.spec.ts`                        |
| T18 | **Receipt tampering or gaps**                                                                                           | `receipts` and `transfer_notes` are append-only with gapless numbers assigned inside the payment transaction; a gap check is part of `verifyBooks`                                                                                                  | `tests/payments.test.ts`                                                 |
| T19 | **Sandbox misuse**: a real prompt to someone's phone                                                                    | Opt-in behind an acknowledgement that is never stored, flat KES 1, no phone prefill; tests and CI block the gateway hosts                                                                                                                           | `tests/payRequests.test.ts`, `e2e/fixtures.ts`                           |
| T20 | **Oversized body, bad JSON, unknown fields**                                                                            | A 1 MB cap, allow-listed fields, typed validators, safe error messages                                                                                                                                                                              | `tests/validate.test.ts`, `tests/http.test.ts`                           |
| T21 | **Backdating an off-day** to erase arrears and fees                                                                     | Off-days start today or later; a past due date never moves; a request that passes the monthly allowance needs a manager and a reason                                                                                                                | `tests/requests.test.ts`                                                 |

## Residual risk

- **Demo is a browser.** The visitor can edit their own database in DevTools. That is acceptable for per-visitor demo data
  and not acceptable in production; a real deployment runs the same code on a server where the visitor cannot reach the file.
- **Desk cash.** An agent can still record cash that was never received. The controls (unique receipt-book number, gapless
  receipts, the audit log, a weekly desk-cash line for a manager to check against the bank) make it visible, not impossible.
  A second-person confirmation is on the roadmap (DECISIONS, "What I would change").
- **A typed phone number is weak agreement evidence.** See PRODUCT assumption A6; a dispute would need more.
- **The session cookie in the demo is held by the page**, because no request crosses a network. A real deployment uses an
  `HttpOnly` cookie. Stated in `web/src/runtime/cookies.ts`.
- **PBKDF2** at 600,000 iterations (OWASP guidance for PBKDF2-HMAC-SHA256). Measured numbers are in
  `docs/evidence/performance.json`. On a Cloudflare Worker free plan (10 ms CPU) this cost would not fit; a Worker deployment
  would need a lower, measured value. Not deployed, so not measured there.
- **Gateway key.** The static demo uses the gateway's public demo key by design (capped payments for the demo merchant).
  A real deployment keeps a secret key on the server only.
- **No data-protection programme.** A real financier needs consent, a retention period, export and deletion, and likely
  registration with the Data Protection Commissioner (see PRODUCT section 8 and OPERATIONS).

## OWASP ASVS Level 1 items checked

| ASVS area          | Item                                                                                              | Where it is proven                                  |
| ------------------ | ------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| V2 Authentication  | PINs stored only as salted PBKDF2-SHA256 hashes; lockout with back-off; a generic failure message | `server/auth.ts`, `tests/http.test.ts`              |
| V3 Session         | Server-side session, expiry, idle timeout, sign-out invalidates                                   | `tests/http.test.ts`                                |
| V4 Access control  | A role check on every route and a scope check on every record                                     | `tests/http.test.ts`, `e2e/security.spec.ts`        |
| V5 Validation      | Typed, allow-listed input; whole-shilling amounts; size limit                                     | `tests/validate.test.ts`                            |
| V7 Errors/logging  | Safe messages; an audit log without phone numbers or secrets                                      | `tests/http.test.ts`                                |
| V8 Data protection | Minimal rider data; a masked phone; a keyed hash                                                  | `tests/seed.test.ts`                                |
| V10 Malicious code | No third-party runtime scripts; a content policy                                                  | `e2e/security.spec.ts`, `docs/evidence/headers.txt` |
| V12 Files          | No uploads                                                                                        | n/a                                                 |
| V13 API            | Same-origin and CSRF; `Idempotency-Key` on creates                                                | `tests/http.test.ts`                                |
| V14 Config         | Security headers on every server response; `.env*` ignored; a secret scan in CI                   | `docs/evidence/headers.txt`, CI                     |
