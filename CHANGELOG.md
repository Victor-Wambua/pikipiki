# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- Receipt links in the payment list are at least 48 px tall on a phone.
- Every count sentence uses the singular where it should ("1 contract", "1 receipt", "1 day"), through one `plural` helper, with a test.

## [0.1.0] - 2026-11-30

First release: a working demo and the server code behind it.

### Added

- Contracts: bike models and prices, contract templates (deposit percent, a finance charge that becomes one flat shilling amount, number of payments, daily or weekly, rest day, grace days, a late fee capped per month and in total, off-days allowed per month), riders and bikes.
- The counter flow: a quote that shows cash price, deposit, the flat finance charge, total to pay, the regular payment and the expected last date, the agreement in plain words, the rider's own phone number as confirmation, and a stored SHA-256 of what was shown. A contract is never edited, only versioned.
- Schedule, off-day, allocation and late-fee rules as pure functions with property tests: deposit plus payments equal the total exactly, the remainder goes to the last payment once, an approved off-day moves the end date by exactly its number and never creates arrears, an allocation sums to its payment, fees are capped and never charged on a fee.
- Payment by M-Pesa prompt: an in-browser simulator (default), the mock gateway (up to KES 1,000), and an opt-in Safaricom sandbox gate (a flat KES 1 test kept out of balances, never remembered). "Confirming" until the gateway says succeeded; a late or flagged success goes to a manager. Cash taken by an agent is recorded at the desk with a receipt-book number.
- Receipts that say how much went to the bike, to the finance charge and to late fees; gapless numbers; a statement; an ownership-transfer note when a contract is paid in full.
- Off-days and breakdowns (a rider asks, a different person decides, a manager when the monthly allowance is passed) and "more time" (spread what is left over more payments).
- Compliance dates for insurance, inspection and licence, a papers list, drafted reminders (never sent) and an exception when insurance has lapsed.
- Arrears: ageing buckets, a call list with contacts and promises to pay (a record, not money).
- A default process with four stages where every step is proposed by one person and approved by a different manager, and the decision by a second manager. No tracking, no immobiliser, no repossession.
- A portfolio screen: collected today, week and month, collection against schedule, portfolio at risk, yield, riders at risk, off-days used, papers, desk cash, what waits for a person; a weekly summary.
- Four roles (rider, agent, manager, auditor) enforced on the server, an audit log, a double-entry journal with append-only triggers and a books check.
- A labelled demo clock and a Reset demo control; the demo runs the real server code and SQLite (WebAssembly) in the browser, installable and usable offline, with an update bar. The database engine loads after sign-in, so the first screen is about 44 KB.
- Light and dark themes, print styles, forced-colours support.
