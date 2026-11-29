import { DEMO_PIN } from '../../shared/demo.ts';
import { dueDates } from '../../shared/schedule.ts';
import { addDays, nairobiDate, startOfNairobiDay } from '../../shared/time.ts';
import type { Config } from '../config.ts';
import type { Db } from '../db/core.ts';
import { get, insert } from '../db/core.ts';
import { recordPaper } from '../domain/compliance.ts';
import { createContract, quoteContract, slotPositions, loadContract } from '../domain/contracts.ts';
import type { Actor, Ctx } from '../domain/context.ts';
import { runDay } from '../domain/day.ts';
import { decide, openCase, propose } from '../domain/defaults.ts';
import { recordContact, recordPromise } from '../domain/followup.ts';
import { recordPayment } from '../domain/ledger.ts';
import { createOffDayRequest, createRescheduleRequest, decideRequest } from '../domain/requests.ts';
import {
  createBike,
  createRider,
  saveModel,
  saveTemplate,
  updateFinancier,
  type TemplateInput,
} from '../domain/setup.ts';

/**
 * Synthetic data for the demo and the tests. Every name, plate, number and amount is invented. Phone numbers are
 * in the 0700 000 xxx block. History is built by running the real domain code day by day on a stepping clock, so
 * every receipt, late fee, off-day and journal line was made by the same rules as a live one. The data is dated
 * relative to `now`, so the ageing buckets are filled whatever day the demo is opened.
 */
export { DEMO_PIN };
export const HISTORY_DAYS = 56;

export interface SeedOptions {
  now: number;
  config: Config;
  /** PBKDF2 hash of DEMO_PIN, precomputed so opening the demo does not spend CPU deriving it. */
  pinHash: string;
  yieldToMain?: () => Promise<void>;
}

const TEMPLATES: Record<string, TemplateInput> = {
  daily: {
    name: 'Daily, 300 payments, Sunday rest',
    depositPercent: 15,
    financeChargePercent: 20,
    payments: 300,
    cadence: 'daily',
    restWeekday: 6,
    graceDays: 1,
    lateFeeFlatKes: 20,
    lateFeeCapMonthKes: 200,
    lateFeeCapTotalKes: 3_000,
    offDaysPerMonth: 8,
    active: true,
  },
  weekly: {
    name: 'Weekly, 52 payments',
    depositPercent: 20,
    financeChargePercent: 18,
    payments: 52,
    cadence: 'weekly',
    restWeekday: null,
    graceDays: 2,
    lateFeeFlatKes: 100,
    lateFeeCapMonthKes: 300,
    lateFeeCapTotalKes: 3_000,
    offDaysPerMonth: 2,
    active: true,
  },
  short: {
    name: 'Short lease, 40 days, Sunday rest',
    depositPercent: 20,
    financeChargePercent: 10,
    payments: 40,
    cadence: 'daily',
    restWeekday: 6,
    graceDays: 1,
    lateFeeFlatKes: 30,
    lateFeeCapMonthKes: 300,
    lateFeeCapTotalKes: 1_500,
    offDaysPerMonth: 4,
    active: true,
  },
};

const MODELS: Record<string, [string, number]> = {
  roadster: ['Roadster 150', 150_000],
  commuter: ['Commuter 125', 135_000],
  cargo: ['Cargo 175', 165_000],
  used: ['Used Roadster 125', 40_000],
};

const RIDERS = {
  juma: ['Juma Demo', '0700000101'],
  amos: ['Amos Demo', '0700000102'],
  baraka: ['Baraka Demo', '0700000103'],
  caleb: ['Caleb Demo', '0700000104'],
  dennis: ['Dennis Demo', '0700000105'],
  esther: ['Esther Demo', '0700000106'],
  felix: ['Felix Demo', '0700000107'],
  grace: ['Grace Demo', '0700000108'],
  hassan: ['Hassan Demo', '0700000109'],
  ivy: ['Ivy Demo', '0700000110'],
  joel: ['Joel Demo', '0700000111'],
} as const satisfies Record<string, readonly [string, string]>;

type Who = keyof typeof RIDERS;

/** What each rider's contract does over the history. */
interface Script {
  who: Who;
  model: keyof typeof MODELS;
  template: keyof typeof TEMPLATES;
  plate: string;
  /** Calendar days before today the contract was agreed, or 'final-today' to land the last payment on today. */
  start: number | 'final-today' | 'final-week-ago';
  /** The rider has paid nothing for this many calendar days up to today. */
  behindDays?: number;
  /** On the last day, this many further payments are paid ahead. */
  ahead?: number;
  /** Payments at the end that are not paid at all (the contract is nearly complete). */
  leaveLast?: number;
  papers?: { insurance?: number; inspection?: number; licence?: number };
}

const SCRIPTS: Script[] = [
  {
    who: 'juma',
    model: 'roadster',
    template: 'daily',
    plate: 'KMEA 101A',
    start: 41,
    papers: { insurance: 210, inspection: 12, licence: 180 },
  },
  { who: 'baraka', model: 'roadster', template: 'daily', plate: 'KMEB 102B', start: 38, ahead: 5 },
  {
    who: 'caleb',
    model: 'commuter',
    template: 'daily',
    plate: 'KMEC 103C',
    start: 34,
    behindDays: 4,
  },
  {
    who: 'dennis',
    model: 'roadster',
    template: 'daily',
    plate: 'KMED 104D',
    start: 40,
    behindDays: 14,
  },
  {
    who: 'esther',
    model: 'cargo',
    template: 'daily',
    plate: 'KMEE 105E',
    start: 54,
    behindDays: 35,
  },
  {
    who: 'felix',
    model: 'roadster',
    template: 'daily',
    plate: 'KMEF 106F',
    start: 55,
    behindDays: 52,
  },
  {
    who: 'grace',
    model: 'used',
    template: 'short',
    plate: 'KMEG 107G',
    start: 'final-today',
    leaveLast: 1,
  },
  { who: 'hassan', model: 'used', template: 'short', plate: 'KMEH 108H', start: 'final-week-ago' },
  {
    who: 'ivy',
    model: 'commuter',
    template: 'daily',
    plate: 'KMEI 109I',
    start: 30,
    papers: { insurance: -6, inspection: 90, licence: 90 },
  },
  { who: 'joel', model: 'commuter', template: 'weekly', plate: 'KMEJ 110J', start: 49 },
];

export async function seedDemo(db: Db, opts: SeedOptions): Promise<{ firstDay: string }> {
  const today = nairobiDate(opts.now);
  const first = addDays(today, -HISTORY_DAYS);
  let at = startOfNairobiDay(first) + 9 * 3_600_000;
  const now = () => at;
  const user = (username: string, name: string, role: string, riderId: number | null = null) =>
    insert(
      db,
      'INSERT INTO users (username, name, role, pin_hash, rider_id, created_at) VALUES (?,?,?,?,?,?)',
      username,
      name,
      role,
      opts.pinHash,
      riderId,
      now(),
    );
  const actor = (
    id: number,
    name: string,
    role: Actor['role'],
    riderId: number | null = null,
  ): Actor => ({
    id,
    name,
    role,
    riderId,
  });
  const mercyId = user('mercy', 'Mercy Manager (demo)', 'manager');
  user('peter', 'Peter Treasurer (demo)', 'manager');
  const wanjiruId = user('wanjiru', 'Wanjiru Agent (demo)', 'agent');
  user('faith', 'Faith Auditor (demo)', 'auditor');
  const ctx = (a: Actor): Ctx => ({ db, now, actor: a, requestId: 'seed' });
  const MERCY = ctx(actor(mercyId, 'Mercy Manager (demo)', 'manager'));
  const WANJIRU = ctx(actor(wanjiruId, 'Wanjiru Agent (demo)', 'agent'));

  updateFinancier(MERCY, { name: 'Eastlands Boda Finance (demo)', place: 'Nairobi, demo data' });
  const modelIds: Record<string, number> = {};
  for (const [k, [name, price]] of Object.entries(MODELS))
    modelIds[k] = saveModel(MERCY, null, { name, cashPriceKes: price, active: true });
  const templateIds: Record<string, number> = {};
  for (const [k, t] of Object.entries(TEMPLATES)) templateIds[k] = saveTemplate(MERCY, null, t);
  const riderIds: Record<string, number> = {};
  for (const [k, [name, phone]] of Object.entries(RIDERS))
    riderIds[k] = await createRider(WANJIRU, opts.config.phoneHashKey, { name, phone });
  const jumaUser = user('juma', RIDERS.juma[0], 'rider', riderIds.juma as number);
  user('amos', RIDERS.amos[0], 'rider', riderIds.amos as number);
  const JUMA = ctx(actor(jumaUser, RIDERS.juma[0], 'rider', riderIds.juma as number));

  const bikeIds = new Map<Script, number>();
  for (const s of SCRIPTS)
    bikeIds.set(s, createBike(WANJIRU, { modelId: modelIds[s.model] as number, plate: s.plate }));
  // Two bikes in stock for the guided path: one registered, one whose plate is not issued yet.
  createBike(WANJIRU, { modelId: modelIds.roadster as number, plate: 'KMEK 111K' });
  createBike(WANJIRU, { modelId: modelIds.roadster as number, plate: '' });

  // Work out when the two short leases start so their last payments land where the demo needs them.
  const startOffset = (s: Script): number => {
    if (typeof s.start === 'number') return s.start;
    const t = TEMPLATES.short as TemplateInput;
    const wanted = s.start === 'final-today' ? today : addDays(today, -7);
    let best = 40;
    for (let x = 30; x <= HISTORY_DAYS; x += 1) {
      const dates = dueDates(
        { cadence: t.cadence, restWeekday: t.restWeekday, startDate: addDays(today, -x) },
        new Set(),
        t.payments,
      );
      const last = dates[dates.length - 1] as string;
      if (last <= wanted) {
        best = x;
        break;
      }
    }
    return best;
  };

  const contractIds = new Map<Script, number>();
  let receiptN = 0;
  let deskN = 0;
  const paperDates = (s: Script) => ({
    insurance: addDays(today, s.papers?.insurance ?? 180),
    inspection: addDays(today, s.papers?.inspection ?? 120),
    licence: addDays(today, s.papers?.licence ?? 150),
  });

  for (let day = 0; day <= HISTORY_DAYS; day += 1) {
    const date = addDays(first, day);
    at = startOfNairobiDay(date) + 5 * 60_000;
    runDay(MERCY);
    at = startOfNairobiDay(date) + 10 * 3_600_000;

    for (const s of SCRIPTS.filter((x) => addDays(today, -startOffset(x)) === date)) {
      const base = {
        riderId: riderIds[s.who] as number,
        bikeId: bikeIds.get(s) as number,
        templateId: templateIds[s.template] as number,
      };
      const q = await quoteContract(WANJIRU, base);
      const { contractId } = await createContract(WANJIRU, opts.config.phoneHashKey, {
        ...base,
        summaryHash: q.summaryHash,
        confirmPhone: RIDERS[s.who][1],
      });
      contractIds.set(s, contractId);
      deskN += 1;
      recordPayment(WANJIRU, {
        contractId,
        amountKes: q.depositKes,
        method: 'desk',
        sourceRef: `desk:BK-${String(deskN).padStart(4, '0')}`,
        deskRef: `BK-${String(deskN).padStart(4, '0')}`,
        payerMasked: '2547****000',
        note: 'Deposit at the desk',
      });
      const p = paperDates(s);
      for (const kind of ['insurance', 'inspection', 'licence'] as const)
        recordPaper(WANJIRU, { bikeId: bikeIds.get(s) as number, kind, expiresOn: p[kind] });
    }

    for (const s of SCRIPTS) {
      const contractId = contractIds.get(s);
      if (contractId === undefined) continue;
      if (s.behindDays !== undefined && date > addDays(today, -s.behindDays)) continue;
      const c = loadContract(db, contractId);
      const slots = slotPositions(db, c);
      const due = slots.filter(
        (x) =>
          x.kind === 'instalment' &&
          x.closedKes === 0 &&
          x.dueDate <= date &&
          x.seq <= c.payments - (s.leaveLast ?? 0),
      );
      const owed = due.reduce((a, x) => a + x.outstandingKes, 0);
      const fees = (
        get<{ n: number }>(
          db,
          `SELECT COALESCE(SUM(f.amount_kes - COALESCE((SELECT SUM(amount_kes) FROM allocations WHERE fee_id = f.id),0)),0) AS n
             FROM fees f WHERE f.contract_id = ?`,
          contractId,
        ) as { n: number }
      ).n;
      if (owed > 0 && due.some((x) => x.dueDate === date)) {
        receiptN += 1;
        recordPayment(WANJIRU, {
          contractId,
          amountKes: owed + fees,
          method: 'mpesa_prompt',
          sourceRef: `seed:${receiptN}`,
          mpesaReceipt: `SEED${String(receiptN).padStart(6, '0')}`,
          payerMasked: '2547****000',
          note: 'Demo history',
        });
      }
    }

    // Juma reports a garage week 20 days after his contract starts; an agent approves it.
    const juma = SCRIPTS[0] as Script;
    const jumaId = contractIds.get(juma);
    if (jumaId !== undefined && date === addDays(today, -startOffset(juma) + 19)) {
      const reqId = createOffDayRequest(JUMA, {
        contractId: jumaId,
        from: addDays(date, 1),
        to: addDays(date, 6),
        reason: 'garage',
        note: 'Bike in the garage for a new clutch.',
      });
      at += 3_600_000;
      decideRequest(WANJIRU, { id: reqId, approve: true, note: 'Garage receipt seen.' });
    }
    if (opts.yieldToMain) await opts.yieldToMain();
  }

  at = startOfNairobiDay(today) + 10 * 3_600_000;
  const by = (who: Who) => contractIds.get(SCRIPTS.find((x) => x.who === who) as Script) as number;

  // Baraka pays five days ahead.
  const baraka = SCRIPTS.find((x) => x.who === 'baraka') as Script;
  if (baraka.ahead) {
    const c = loadContract(db, by('baraka'));
    const next = slotPositions(db, c).filter((x) => x.outstandingKes > 0);
    const amount = next.slice(0, baraka.ahead).reduce((a, x) => a + x.outstandingKes, 0);
    receiptN += 1;
    recordPayment(WANJIRU, {
      contractId: c.id,
      amountKes: amount,
      method: 'mpesa_prompt',
      sourceRef: `seed:${receiptN}`,
      mpesaReceipt: `SEED${String(receiptN).padStart(6, '0')}`,
      payerMasked: '2547****000',
      note: 'Paid ahead',
    });
  }

  // Caleb has promised KES 1,020 tomorrow; Dennis was called twice and asked for a longer schedule.
  recordContact(WANJIRU, {
    contractId: by('caleb'),
    channel: 'call',
    outcome: 'promised',
    note: 'Spoke at the stage. Customer was ill, will pay two days tomorrow.',
  });
  recordPromise(WANJIRU, {
    contractId: by('caleb'),
    promisedOn: addDays(today, 1),
    amountKes: 1_020,
    note: 'Two days on Tuesday.',
  });
  recordContact(WANJIRU, {
    contractId: by('dennis'),
    channel: 'call',
    outcome: 'no_answer',
    note: 'No answer. Left a message.',
  });
  recordContact(WANJIRU, {
    contractId: by('dennis'),
    channel: 'visit',
    outcome: 'reached',
    note: 'Found him at the stage. Business is slow, asked to spread the balance.',
  });
  createRescheduleRequest(WANJIRU, {
    contractId: by('dennis'),
    newPayments: 400,
    note: 'Slow business since the road works. Asks for a longer schedule.',
  });

  // Felix: the case has been walked to the committee stage, with a manager's approval at each step.
  const felix = by('felix');
  const caseId = openCase(WANJIRU, felix, 'Fifty days behind and no answer to calls.');
  propose(WANJIRU, caseId, { note: 'Reminder sent, no answer. Formal notice next.' });
  decide(MERCY, caseId, true, 'Agreed. Send the formal notice.');
  propose(WANJIRU, caseId, { note: 'Notice delivered, no reply in two weeks.' });
  decide(MERCY, caseId, true, 'To the committee.');

  // Hassan finished earlier. A second prompt for the same day arrived after he was paid up: held for a person.
  receiptN += 1;
  recordPayment(WANJIRU, {
    contractId: by('hassan'),
    amountKes: 500,
    method: 'mpesa_prompt',
    sourceRef: `seed:${receiptN}`,
    mpesaReceipt: `SEED${String(receiptN).padStart(6, '0')}`,
    payerMasked: '2547****109',
    note: 'Second prompt, arrived after the contract was paid',
  });
  return { firstDay: first };
}
