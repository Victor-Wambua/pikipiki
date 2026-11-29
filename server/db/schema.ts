import type { Db } from './core.ts';

/**
 * Schema, in numbered migrations. The money and record tables are append-only: triggers refuse UPDATE and DELETE.
 * Other triggers stop an allocation from exceeding its payment or its target, a late fee from exceeding either
 * cap, a late fee from being charged on anything but a payment slot, a receipt number from skipping, a test
 * payment from touching a balance, a contract's agreed terms from being edited, a bike from being on two live
 * contracts, and an approval from being made by the person who proposed it. Equality of debits and credits is
 * checked when an entry is posted (`journal.ts`) and re-checked by `verifyBooks`.
 */
const APPEND_ONLY = [
  'contract_versions',
  'contract_bikes',
  'schedule_days',
  'slot_closures',
  'off_days',
  'approvals',
  'payments',
  'receipts',
  'allocations',
  'fees',
  'waivers',
  'credits',
  'compliance_dates',
  'promises',
  'contacts',
  'reminders',
  'default_events',
  'transfer_notes',
  'journal_entries',
  'journal_lines',
  'audit_log',
  'days',
];

const MIGRATION_1 = `
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE financiers (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  place TEXT NOT NULL DEFAULT '' CHECK (length(place) <= 80)
);

CREATE TABLE riders (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  phone_masked TEXT NOT NULL,
  phone_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  created_by INTEGER
);

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE CHECK (length(username) BETWEEN 2 AND 40),
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('rider','agent','manager','auditor')),
  pin_hash TEXT NOT NULL,
  rider_id INTEGER REFERENCES riders(id),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at INTEGER NOT NULL,
  CHECK ((role = 'rider') = (rider_id IS NOT NULL))
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE login_attempts (
  username TEXT PRIMARY KEY,
  failures INTEGER NOT NULL,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE idempotency_keys (
  key TEXT NOT NULL,
  scope TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status INTEGER NOT NULL,
  response TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (key, scope)
);

CREATE TABLE bike_models (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  cash_price_kes INTEGER NOT NULL CHECK (cash_price_kes BETWEEN 1 AND 10000000),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
);

CREATE TABLE bikes (
  id INTEGER PRIMARY KEY,
  model_id INTEGER NOT NULL REFERENCES bike_models(id),
  plate TEXT UNIQUE CHECK (plate IS NULL OR length(plate) BETWEEN 6 AND 10),
  created_at INTEGER NOT NULL,
  created_by INTEGER
);

CREATE TABLE contract_templates (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  deposit_percent INTEGER NOT NULL CHECK (deposit_percent BETWEEN 5 AND 60),
  -- a share of the balance after the deposit, turned into ONE shilling amount when a contract is agreed
  finance_charge_percent INTEGER NOT NULL CHECK (finance_charge_percent BETWEEN 0 AND 40),
  payments INTEGER NOT NULL CHECK (payments BETWEEN 4 AND 730),
  cadence TEXT NOT NULL CHECK (cadence IN ('daily','weekly')),
  rest_weekday INTEGER CHECK (rest_weekday IS NULL OR rest_weekday BETWEEN 0 AND 6),
  grace_days INTEGER NOT NULL CHECK (grace_days BETWEEN 0 AND 7),
  late_fee_flat_kes INTEGER NOT NULL DEFAULT 0 CHECK (late_fee_flat_kes BETWEEN 0 AND 10000000),
  late_fee_cap_month_kes INTEGER NOT NULL DEFAULT 0 CHECK (late_fee_cap_month_kes BETWEEN 0 AND 10000000),
  late_fee_cap_total_kes INTEGER NOT NULL DEFAULT 0 CHECK (late_fee_cap_total_kes BETWEEN 0 AND 10000000),
  off_days_per_month INTEGER NOT NULL DEFAULT 0 CHECK (off_days_per_month BETWEEN 0 AND 20),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  CHECK (cadence = 'daily' OR rest_weekday IS NULL)
);

CREATE TABLE contracts (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  rider_id INTEGER NOT NULL REFERENCES riders(id),
  model_id INTEGER NOT NULL REFERENCES bike_models(id),
  model_name TEXT NOT NULL,
  template_id INTEGER NOT NULL REFERENCES contract_templates(id),
  template_name TEXT NOT NULL,
  -- the agreed terms: frozen by a trigger
  cash_price_kes INTEGER NOT NULL,
  deposit_percent INTEGER NOT NULL,
  deposit_kes INTEGER NOT NULL,
  finance_charge_kes INTEGER NOT NULL,
  payments INTEGER NOT NULL,
  cadence TEXT NOT NULL,
  rest_weekday INTEGER,
  agreement_date TEXT NOT NULL,
  grace_days INTEGER NOT NULL,
  late_fee_flat_kes INTEGER NOT NULL,
  late_fee_cap_month_kes INTEGER NOT NULL,
  late_fee_cap_total_kes INTEGER NOT NULL,
  off_days_per_month INTEGER NOT NULL,
  total_to_pay_kes INTEGER NOT NULL,
  agreement_text TEXT NOT NULL,
  agreement_hash TEXT NOT NULL,
  confirmed_phone_masked TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_by INTEGER,
  -- what changes
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','defaulted','cancelled')),
  status_reason TEXT NOT NULL DEFAULT '',
  status_at INTEGER,
  CHECK (total_to_pay_kes = cash_price_kes + finance_charge_kes)
);
CREATE INDEX contracts_rider ON contracts(rider_id);
CREATE INDEX contracts_status ON contracts(status);

CREATE TRIGGER contracts_terms_are_frozen BEFORE UPDATE ON contracts
WHEN NEW.code <> OLD.code OR NEW.rider_id <> OLD.rider_id OR NEW.model_id <> OLD.model_id
  OR NEW.model_name <> OLD.model_name OR NEW.template_id <> OLD.template_id
  OR NEW.cash_price_kes <> OLD.cash_price_kes OR NEW.deposit_percent <> OLD.deposit_percent
  OR NEW.deposit_kes <> OLD.deposit_kes OR NEW.finance_charge_kes <> OLD.finance_charge_kes
  OR NEW.payments <> OLD.payments OR NEW.cadence <> OLD.cadence
  OR COALESCE(NEW.rest_weekday, -1) <> COALESCE(OLD.rest_weekday, -1)
  OR NEW.agreement_date <> OLD.agreement_date OR NEW.grace_days <> OLD.grace_days
  OR NEW.late_fee_flat_kes <> OLD.late_fee_flat_kes
  OR NEW.late_fee_cap_month_kes <> OLD.late_fee_cap_month_kes
  OR NEW.late_fee_cap_total_kes <> OLD.late_fee_cap_total_kes
  OR NEW.off_days_per_month <> OLD.off_days_per_month
  OR NEW.total_to_pay_kes <> OLD.total_to_pay_kes OR NEW.agreement_text <> OLD.agreement_text
  OR NEW.agreement_hash <> OLD.agreement_hash OR NEW.confirmed_phone_masked <> OLD.confirmed_phone_masked
  OR NEW.created_at <> OLD.created_at
BEGIN SELECT RAISE(ABORT, 'the agreed terms of a contract are never edited'); END;
CREATE TRIGGER contracts_no_delete BEFORE DELETE ON contracts BEGIN SELECT RAISE(ABORT, 'contracts are never deleted'); END;

CREATE TABLE contract_versions (
  id INTEGER PRIMARY KEY,
  contract_id INTEGER NOT NULL REFERENCES contracts(id),
  version INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('agreed','off_days','reschedule','bike_swap')),
  reason TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 300),
  request_id INTEGER,
  approved_by INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (contract_id, version)
);

CREATE TABLE contract_bikes (
  id INTEGER PRIMARY KEY,
  contract_id INTEGER NOT NULL REFERENCES contracts(id),
  bike_id INTEGER NOT NULL REFERENCES bikes(id),
  version_id INTEGER NOT NULL REFERENCES contract_versions(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX contract_bikes_bike ON contract_bikes(bike_id);
-- One bike is on one live contract at a time: the bike a contract holds now is its newest row here.
CREATE TRIGGER contract_bikes_one_live_contract BEFORE INSERT ON contract_bikes
BEGIN
  SELECT RAISE(ABORT, 'that bike is already on another live contract')
  WHERE EXISTS (
    SELECT 1 FROM contract_bikes cb JOIN contracts c ON c.id = cb.contract_id
     WHERE cb.bike_id = NEW.bike_id AND c.id <> NEW.contract_id AND c.status IN ('active','defaulted')
       AND cb.id = (SELECT MAX(id) FROM contract_bikes WHERE contract_id = c.id));
END;

CREATE TABLE schedule_days (
  id INTEGER PRIMARY KEY,
  contract_id INTEGER NOT NULL REFERENCES contracts(id),
  seq INTEGER NOT NULL CHECK (seq >= 0),
  version_id INTEGER NOT NULL REFERENCES contract_versions(id),
  -- position in the date sequence; the due date is derived from it and the approved off-days
  pos INTEGER NOT NULL CHECK (pos >= 0),
  kind TEXT NOT NULL CHECK (kind IN ('deposit','instalment')),
  principal_kes INTEGER NOT NULL CHECK (principal_kes >= 0),
  charge_kes INTEGER NOT NULL CHECK (charge_kes >= 0),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  UNIQUE (contract_id, seq),
  CHECK (amount_kes = principal_kes + charge_kes)
);

-- When a reschedule is approved, what was still owed on a slot moves to new slots. The slot is then closed.
CREATE TABLE slot_closures (
  id INTEGER PRIMARY KEY,
  slot_id INTEGER NOT NULL UNIQUE REFERENCES schedule_days(id),
  version_id INTEGER NOT NULL REFERENCES contract_versions(id),
  principal_kes INTEGER NOT NULL CHECK (principal_kes >= 0),
  charge_kes INTEGER NOT NULL CHECK (charge_kes >= 0),
  created_at INTEGER NOT NULL
);
CREATE TRIGGER slot_closures_within_slot AFTER INSERT ON slot_closures
BEGIN
  SELECT RAISE(ABORT, 'allocations and closures exceed the slot')
  WHERE (SELECT COALESCE(SUM(amount_kes),0) FROM allocations WHERE slot_id = NEW.slot_id)
      + NEW.principal_kes + NEW.charge_kes
      > (SELECT amount_kes FROM schedule_days WHERE id = NEW.slot_id);
END;

CREATE TABLE requests (
  id INTEGER PRIMARY KEY,
  contract_id INTEGER NOT NULL REFERENCES contracts(id),
  kind TEXT NOT NULL CHECK (kind IN ('off_days','reschedule')),
  from_date TEXT,
  to_date TEXT,
  reason TEXT NOT NULL DEFAULT '' CHECK (reason IN ('','garage','sick','family','other')),
  new_payments INTEGER,
  over_allowance INTEGER NOT NULL DEFAULT 0 CHECK (over_allowance IN (0,1)),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  decided_by INTEGER,
  decided_at INTEGER,
  decision_note TEXT NOT NULL DEFAULT '',
  CHECK (kind <> 'off_days' OR (from_date IS NOT NULL AND to_date IS NOT NULL AND reason <> '')),
  CHECK (kind <> 'reschedule' OR new_payments IS NOT NULL)
);
CREATE INDEX requests_contract ON requests(contract_id, status);

CREATE TABLE off_days (
  id INTEGER PRIMARY KEY,
  contract_id INTEGER NOT NULL REFERENCES contracts(id),
  date TEXT NOT NULL,
  request_id INTEGER NOT NULL REFERENCES requests(id),
  approved_by INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (contract_id, date)
);

-- A recorded decision. The person who decided is never the person who proposed.
CREATE TABLE approvals (
  id INTEGER PRIMARY KEY,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('request','default_case')),
  subject_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  proposed_by INTEGER NOT NULL,
  decided_by INTEGER NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approve','reject')),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  at INTEGER NOT NULL,
  CHECK (decided_by <> proposed_by)
);
CREATE INDEX approvals_subject ON approvals(subject_type, subject_id);

CREATE TABLE payments (
  id INTEGER PRIMARY KEY,
  contract_id INTEGER NOT NULL REFERENCES contracts(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes BETWEEN 1 AND 10000000),
  method TEXT NOT NULL CHECK (method IN ('mpesa_prompt','sandbox_test','desk')),
  is_test INTEGER NOT NULL DEFAULT 0 CHECK (is_test IN (0,1)),
  source_ref TEXT NOT NULL UNIQUE,
  mpesa_receipt TEXT,
  desk_ref TEXT,
  payer_masked TEXT,
  received_at INTEGER NOT NULL,
  recorded_by INTEGER,
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  CHECK ((method = 'sandbox_test') = (is_test = 1)),
  CHECK ((method = 'desk') = (desk_ref IS NOT NULL))
);
CREATE UNIQUE INDEX payments_mpesa_receipt ON payments(mpesa_receipt) WHERE mpesa_receipt IS NOT NULL AND is_test = 0;
CREATE UNIQUE INDEX payments_desk_ref ON payments(desk_ref) WHERE desk_ref IS NOT NULL;
CREATE INDEX payments_contract ON payments(contract_id, received_at, id);

CREATE TABLE receipts (
  id INTEGER PRIMARY KEY,
  series TEXT NOT NULL CHECK (series IN ('R','T')),
  no INTEGER NOT NULL CHECK (no >= 1),
  contract_id INTEGER NOT NULL REFERENCES contracts(id),
  payment_id INTEGER NOT NULL UNIQUE REFERENCES payments(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  issued_at INTEGER NOT NULL,
  UNIQUE (series, no)
);
CREATE TRIGGER receipts_gapless BEFORE INSERT ON receipts
BEGIN
  SELECT RAISE(ABORT, 'receipt numbers must be gapless')
  WHERE NEW.no <> COALESCE((SELECT MAX(no) FROM receipts WHERE series = NEW.series), 0) + 1;
END;

CREATE TABLE fees (
  id INTEGER PRIMARY KEY,
  contract_id INTEGER NOT NULL REFERENCES contracts(id),
  slot_id INTEGER NOT NULL UNIQUE REFERENCES schedule_days(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  assessed_on TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX fees_contract ON fees(contract_id);
-- A late fee can be charged only on a payment slot (never on the deposit, never on another fee), once, and
-- never above the contract's flat amount, its monthly cap or its total cap.
CREATE TRIGGER fees_rules BEFORE INSERT ON fees
BEGIN
  SELECT RAISE(ABORT, 'a late fee can only be charged on a payment of the same contract')
  WHERE (SELECT kind FROM schedule_days WHERE id = NEW.slot_id) IS NOT 'instalment'
     OR (SELECT contract_id FROM schedule_days WHERE id = NEW.slot_id) <> NEW.contract_id;
  SELECT RAISE(ABORT, 'late fee is above the flat amount')
  WHERE NEW.amount_kes > (SELECT late_fee_flat_kes FROM contracts WHERE id = NEW.contract_id);
  SELECT RAISE(ABORT, 'late fees would exceed the monthly cap')
  WHERE (SELECT COALESCE(SUM(amount_kes),0) FROM fees
          WHERE contract_id = NEW.contract_id AND substr(assessed_on,1,7) = substr(NEW.assessed_on,1,7)) + NEW.amount_kes
      > (SELECT late_fee_cap_month_kes FROM contracts WHERE id = NEW.contract_id);
  SELECT RAISE(ABORT, 'late fees would exceed the total cap')
  WHERE (SELECT COALESCE(SUM(amount_kes),0) FROM fees WHERE contract_id = NEW.contract_id) + NEW.amount_kes
      > (SELECT late_fee_cap_total_kes FROM contracts WHERE id = NEW.contract_id);
END;

CREATE TABLE payment_requests (
  id TEXT PRIMARY KEY,
  contract_id INTEGER NOT NULL REFERENCES contracts(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  provider TEXT NOT NULL CHECK (provider IN ('simulator','gateway','sandbox')),
  idem_key TEXT NOT NULL UNIQUE,
  gateway_payment_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('creating','pending','succeeded','failed','cancelled','timed_out','needs_review')),
  flags TEXT NOT NULL DEFAULT '[]',
  result_desc TEXT NOT NULL DEFAULT '',
  receipt TEXT,
  payment_id INTEGER REFERENCES payments(id),
  phone_masked TEXT,
  requested_by INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_polled_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX payment_requests_contract ON payment_requests(contract_id);

CREATE TABLE allocations (
  id INTEGER PRIMARY KEY,
  payment_id INTEGER NOT NULL REFERENCES payments(id),
  slot_id INTEGER REFERENCES schedule_days(id),
  fee_id INTEGER REFERENCES fees(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  principal_kes INTEGER NOT NULL DEFAULT 0 CHECK (principal_kes >= 0),
  charge_kes INTEGER NOT NULL DEFAULT 0 CHECK (charge_kes >= 0),
  created_at INTEGER NOT NULL,
  CHECK ((slot_id IS NULL) <> (fee_id IS NULL)),
  CHECK ((fee_id IS NULL AND principal_kes + charge_kes = amount_kes)
      OR (fee_id IS NOT NULL AND principal_kes = 0 AND charge_kes = 0))
);
CREATE INDEX allocations_slot ON allocations(slot_id);
CREATE INDEX allocations_fee ON allocations(fee_id);
CREATE INDEX allocations_payment ON allocations(payment_id);

CREATE TABLE waivers (
  id INTEGER PRIMARY KEY,
  contract_id INTEGER NOT NULL REFERENCES contracts(id),
  fee_id INTEGER NOT NULL REFERENCES fees(id),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 3 AND 200),
  created_by INTEGER,
  created_at INTEGER NOT NULL
);

-- Allocations (and waivers and closures) together never exceed what a target owes; an allocation never exceeds its
-- payment; a test payment never allocates; payment and target belong to the same contract.
CREATE TRIGGER allocations_rules AFTER INSERT ON allocations
BEGIN
  SELECT RAISE(ABORT, 'allocations exceed the payment')
  WHERE (SELECT COALESCE(SUM(amount_kes),0) FROM allocations WHERE payment_id = NEW.payment_id)
      > (SELECT amount_kes FROM payments WHERE id = NEW.payment_id);
  SELECT RAISE(ABORT, 'a test payment never touches a balance')
  WHERE (SELECT is_test FROM payments WHERE id = NEW.payment_id) = 1;
  SELECT RAISE(ABORT, 'allocations and closures exceed the payment slot')
  WHERE NEW.slot_id IS NOT NULL
    AND (SELECT COALESCE(SUM(amount_kes),0) FROM allocations WHERE slot_id = NEW.slot_id)
      + (SELECT COALESCE(SUM(principal_kes + charge_kes),0) FROM slot_closures WHERE slot_id = NEW.slot_id)
      > (SELECT amount_kes FROM schedule_days WHERE id = NEW.slot_id);
  SELECT RAISE(ABORT, 'allocations and waivers exceed the late fee')
  WHERE NEW.fee_id IS NOT NULL
    AND (SELECT COALESCE(SUM(amount_kes),0) FROM allocations WHERE fee_id = NEW.fee_id)
      + (SELECT COALESCE(SUM(amount_kes),0) FROM waivers WHERE fee_id = NEW.fee_id)
      > (SELECT amount_kes FROM fees WHERE id = NEW.fee_id);
  SELECT RAISE(ABORT, 'payment and target belong to different contracts')
  WHERE (SELECT contract_id FROM payments WHERE id = NEW.payment_id) <>
    COALESCE((SELECT contract_id FROM schedule_days WHERE id = NEW.slot_id), (SELECT contract_id FROM fees WHERE id = NEW.fee_id));
END;
CREATE TRIGGER waivers_rules AFTER INSERT ON waivers
BEGIN
  SELECT RAISE(ABORT, 'allocations and waivers exceed the late fee')
  WHERE (SELECT COALESCE(SUM(amount_kes),0) FROM allocations WHERE fee_id = NEW.fee_id)
      + (SELECT COALESCE(SUM(amount_kes),0) FROM waivers WHERE fee_id = NEW.fee_id)
      > (SELECT amount_kes FROM fees WHERE id = NEW.fee_id);
END;

-- Credit is money received that is not applied to anything because nothing was owed. held - refunded is the balance.
CREATE TABLE credits (
  id INTEGER PRIMARY KEY,
  contract_id INTEGER NOT NULL REFERENCES contracts(id),
  payment_id INTEGER NOT NULL REFERENCES payments(id),
  kind TEXT NOT NULL CHECK (kind IN ('held','refunded')),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX credits_contract ON credits(contract_id);
CREATE TRIGGER credits_never_negative AFTER INSERT ON credits
BEGIN
  SELECT RAISE(ABORT, 'credit held would go below zero')
  WHERE (SELECT COALESCE(SUM(CASE WHEN kind = 'held' THEN amount_kes ELSE -amount_kes END),0)
         FROM credits WHERE payment_id = NEW.payment_id) < 0;
END;

CREATE TABLE compliance_dates (
  id INTEGER PRIMARY KEY,
  bike_id INTEGER NOT NULL REFERENCES bikes(id),
  kind TEXT NOT NULL CHECK (kind IN ('insurance','inspection','licence')),
  expires_on TEXT NOT NULL,
  recorded_by INTEGER,
  recorded_at INTEGER NOT NULL
);
CREATE INDEX compliance_bike ON compliance_dates(bike_id, kind, id);

CREATE TABLE promises (
  id INTEGER PRIMARY KEY,
  contract_id INTEGER NOT NULL REFERENCES contracts(id),
  promised_on TEXT NOT NULL,
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  made_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX promises_contract ON promises(contract_id, id);

CREATE TABLE contacts (
  id INTEGER PRIMARY KEY,
  contract_id INTEGER NOT NULL REFERENCES contracts(id),
  channel TEXT NOT NULL CHECK (channel IN ('call','visit','message')),
  outcome TEXT NOT NULL CHECK (outcome IN ('reached','no_answer','promised','refused','other')),
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  made_by INTEGER,
  at INTEGER NOT NULL
);
CREATE INDEX contacts_contract ON contacts(contract_id, id);

CREATE TABLE reminders (
  id INTEGER PRIMARY KEY,
  contract_id INTEGER NOT NULL REFERENCES contracts(id),
  kind TEXT NOT NULL CHECK (kind IN ('due_soon','overdue','papers_expiring','papers_lapsed')),
  subject TEXT NOT NULL,
  drafted_on TEXT NOT NULL,
  body TEXT NOT NULL,
  UNIQUE (contract_id, kind, subject, drafted_on)
);

CREATE TABLE days (
  date TEXT PRIMARY KEY,
  ran_at INTEGER NOT NULL,
  fees_count INTEGER NOT NULL,
  fees_total_kes INTEGER NOT NULL,
  reminders_count INTEGER NOT NULL,
  flags_count INTEGER NOT NULL
);

CREATE TABLE default_cases (
  id INTEGER PRIMARY KEY,
  contract_id INTEGER NOT NULL REFERENCES contracts(id),
  stage TEXT NOT NULL CHECK (stage IN ('reminder','notice','committee','decision')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  opened_by INTEGER,
  opened_at INTEGER NOT NULL,
  pending_stage TEXT CHECK (pending_stage IS NULL OR pending_stage IN ('notice','committee','decision')),
  pending_outcome TEXT CHECK (pending_outcome IS NULL OR pending_outcome IN ('restructure','withdraw','treat_as_defaulted')),
  pending_by INTEGER,
  pending_note TEXT NOT NULL DEFAULT '',
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('restructure','withdraw','treat_as_defaulted')),
  closed_at INTEGER,
  CHECK ((pending_stage IS NOT NULL OR pending_outcome IS NOT NULL) = (pending_by IS NOT NULL))
);
CREATE UNIQUE INDEX default_cases_one_open ON default_cases(contract_id) WHERE status = 'open';

CREATE TABLE default_events (
  id INTEGER PRIMARY KEY,
  case_id INTEGER NOT NULL REFERENCES default_cases(id),
  at INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('opened','proposed','approved','rejected','decision_proposed','decided')),
  stage TEXT NOT NULL,
  by_user INTEGER,
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  notice TEXT NOT NULL DEFAULT ''
);
CREATE INDEX default_events_case ON default_events(case_id, id);

CREATE TABLE transfer_notes (
  id INTEGER PRIMARY KEY,
  no INTEGER NOT NULL UNIQUE CHECK (no >= 1),
  contract_id INTEGER NOT NULL UNIQUE REFERENCES contracts(id),
  issued_at INTEGER NOT NULL,
  text TEXT NOT NULL
);
CREATE TRIGGER transfer_notes_gapless BEFORE INSERT ON transfer_notes
BEGIN
  SELECT RAISE(ABORT, 'transfer note numbers must be gapless')
  WHERE NEW.no <> COALESCE((SELECT MAX(no) FROM transfer_notes), 0) + 1;
END;

CREATE TABLE journal_entries (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  ref_type TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  total_kes INTEGER NOT NULL CHECK (total_kes > 0),
  created_by INTEGER
);
CREATE TABLE journal_lines (
  id INTEGER PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES journal_entries(id),
  account TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('D','C')),
  amount_kes INTEGER NOT NULL CHECK (amount_kes > 0),
  contract_id INTEGER REFERENCES contracts(id)
);
CREATE INDEX journal_lines_entry ON journal_lines(entry_id);
CREATE INDEX journal_lines_account ON journal_lines(account);
CREATE TRIGGER journal_lines_within_total AFTER INSERT ON journal_lines
BEGIN
  SELECT RAISE(ABORT, 'journal side exceeds the entry total')
  WHERE (SELECT COALESCE(SUM(amount_kes),0) FROM journal_lines WHERE entry_id = NEW.entry_id AND side = NEW.side)
      > (SELECT total_kes FROM journal_entries WHERE id = NEW.entry_id);
END;

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  actor_id INTEGER,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  request_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX audit_entity ON audit_log(entity, entity_id);

CREATE TABLE exceptions (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('gateway_review','credit_held','insurance_lapsed')),
  contract_id INTEGER REFERENCES contracts(id),
  source_ref TEXT NOT NULL UNIQUE,
  mpesa_receipt TEXT,
  amount_kes INTEGER NOT NULL DEFAULT 0 CHECK (amount_kes >= 0),
  raised_at INTEGER NOT NULL,
  phone_masked TEXT,
  details TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  resolution TEXT NOT NULL DEFAULT '',
  payment_id INTEGER REFERENCES payments(id),
  resolved_by INTEGER,
  resolved_at INTEGER
);
CREATE INDEX exceptions_status ON exceptions(status);
`;

const appendOnlyTriggers = (): string =>
  APPEND_ONLY.map(
    (t) => `
CREATE TRIGGER ${t}_no_update BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;
CREATE TRIGGER ${t}_no_delete BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, '${t} is append-only'); END;`,
  ).join('\n');

/** Bump when the schema changes; the browser demo keeps its saved database only for the same version. */
export const SCHEMA_VERSION = 1;

export function migrate(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  const current = row?.user_version ?? 0;
  if (current >= SCHEMA_VERSION) return;
  db.exec('BEGIN');
  try {
    if (current < 1) {
      db.exec(MIGRATION_1);
      db.exec(appendOnlyTriggers());
    }
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
