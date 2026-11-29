# Operations: what exists outside the repository

This project is a static demo. Nothing runs on a server that this project owns, and no secret exists.

## Created or changed outside the repository

| What                                     | Where                                                                                | When       | How to undo                                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------ |
| GitHub Pages site (build type: workflow) | `Victor-Wambua/pikipiki`, Settings > Pages                                           | 2026-11-30 | `gh api -X DELETE repos/Victor-Wambua/pikipiki/pages`                                            |
| Repository description, homepage, topics | `Victor-Wambua/pikipiki` About box                                                   | 2026-11-30 | `gh repo edit Victor-Wambua/pikipiki --homepage "" --description ""` and remove topics in the UI |
| GitHub release `v0.1.0` and tag          | `Victor-Wambua/pikipiki`                                                             | 2026-11-30 | `gh release delete v0.1.0 --cleanup-tag --yes`                                                   |
| Social preview image                     | Settings > General > Social preview (uploaded by the owner; the API has no endpoint) | owner      | Remove it in the same screen                                                                     |

Nothing was deployed to Cloudflare or anywhere else. No Worker, database, DNS record, secret or paid resource was created. No other repository was written to.

## Open items for the owner

- Upload `docs/social-preview.png` in Settings > General > Social preview.
- Dependabot pull requests, if any are open, are listed in the final report with their CI state.
- The device checklist in `docs/ACCEPTANCE.md`, section 4, including the optional own-phone sandbox test.

## Gateway use

The demo's default way of paying is an **in-browser simulator**: no request leaves the page. Two opt-in providers exist:

- **Mock gateway** `https://mpesa-gateway.victorwambua004.workers.dev`, with the gateway's public publishable demo key (public by design, capped at KES 1,000 a payment, mock Daraja, no real money).
- **Safaricom sandbox** `https://gateway-sbx.victorwambua004.workers.dev`, opt-in behind an acknowledgement that is never remembered, a flat KES 1 test charge and no phone prefill.

CI and the browser tests block `workers.dev`. The builder sent no payment to either gateway. Whether approving a sandbox prompt debits a real wallet has not been checked.

## Data protection, retention and deletion (for a real deployment)

The demo's data is invented and lives only in the visitor's browser. Reset demo deletes it all; clearing site data does too.
A real financier would be a data controller under the Data Protection Act 2019 and would need, and this project does **not**
supply: the rider's informed consent, a stated retention period (for example, the contract's life plus the period the financier
must keep financial records, to be confirmed with a professional), an export of a rider's data on request, deletion or
anonymisation when the period ends (the journal and receipts are append-only by design, so a deletion path would anonymise the
rider's name and phone rather than delete money rows), and likely registration with the Data Protection Commissioner. The product
collects a name, a masked phone number with a keyed hash, and a number plate once issued. It collects no ID number, no photo and
no location, and the design forbids tracking (DECISIONS, ADR 9). Not legal advice; confirm with a professional.

## If this becomes a real deployment

The server code in `server/` is written to run on Node or a Cloudflare Worker with D1. Things that would be needed and are **not** done here:

1. A server-side gateway key (a Worker secret, never in the repository) and a Daraja Go Live till or paybill.
2. A scheduled trigger at 00:05 Nairobi calling the day job (`runDay`), with an alert if a day is missed.
3. A phone-hash key (`PIKIPIKI_PHONE_KEY`) set as a host secret; the demo generates one per visitor.
4. A lower, measured PBKDF2 cost if the platform's CPU limit requires it (see docs/THREATS.md).
5. The financier's own data-protection registration, consent wording, retention period, and export and delete paths.
6. An SMS provider, opt-in and unsubscribe for the drafted messages, if the financier wants to send them.
7. A second-person confirmation of desk cash, or a bank-statement match (DECISIONS, "What I would change").

## Routine checks

`npm run check`, `npm run test:coverage:enforce`, `npm run test:e2e`, `npm audit`, `npm run audit:licences`, `npm run secret-scan`, `npm run links`. Dependabot opens at most three grouped pull requests a week.
