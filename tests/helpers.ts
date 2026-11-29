import type { SqlJsStatic } from 'sql.js';
import { openNodeDb } from '../server/db/nodeSqlite.ts';
import { openSqlJsDb } from '../server/db/sqljs.ts';
import type { Db } from '../server/db/core.ts';
import type { Actor, Ctx } from '../server/domain/context.ts';
import { createContract, quoteContract } from '../server/domain/contracts.ts';
import {
  createBike,
  createRider,
  saveModel,
  saveTemplate,
  updateFinancier,
  type TemplateInput,
} from '../server/domain/setup.ts';
import { startOfNairobiDay } from '../shared/time.ts';

let sqlJsModule: Promise<SqlJsStatic> | undefined;

/** A fresh, migrated database. `PIKIPIKI_TEST_DB=sqljs` runs the same tests on the browser's SQLite build. */
export async function openTestDb(): Promise<Db> {
  if (process.env.PIKIPIKI_TEST_DB === 'sqljs') {
    const { default: initSqlJs } = await import('sql.js');
    sqlJsModule ??= initSqlJs();
    return openSqlJsDb(await sqlJsModule);
  }
  return openNodeDb(':memory:');
}

export const MANAGER: Actor = { id: 1, name: 'Test Manager', role: 'manager', riderId: null };
export const MANAGER2: Actor = { id: 2, name: 'Second Manager', role: 'manager', riderId: null };
export const AGENT: Actor = { id: 3, name: 'Test Agent', role: 'agent', riderId: null };
export const AUDITOR: Actor = { id: 4, name: 'Test Auditor', role: 'auditor', riderId: null };

/** A mutable clock set to noon Nairobi on a fixed Monday, so no test depends on the date it runs. */
export function fixedClock(date = '2026-11-30') {
  let t = startOfNairobiDay(date) + 12 * 3600 * 1000;
  return {
    now: () => t,
    set: (d: string, hour = 12, minute = 0) => {
      t = startOfNairobiDay(d) + (hour * 60 + minute) * 60 * 1000;
    },
    advance: (ms: number) => {
      t += ms;
    },
  };
}

export type Clock = ReturnType<typeof fixedClock>;

export function ctxFor(
  db: Db,
  clock: Clock = fixedClock(),
  actor: Actor = MANAGER,
): Ctx & { clock: Clock } {
  return { db, now: clock.now, actor, requestId: 'test', clock };
}

export const as = <T extends Ctx>(ctx: T, actor: Actor): T => ({ ...ctx, actor });

export const PHONE_KEY = 'test-phone-key-not-a-secret';
export const PHONE = '0700000101';

export const DAILY: TemplateInput = {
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
};

export interface World {
  ctx: Ctx & { clock: Clock };
  riderId: number;
  modelId: number;
  bikeId: number;
  templateId: number;
}

export interface WorldOptions {
  date?: string;
  price?: number;
  template?: Partial<TemplateInput>;
}

/**
 * A financier with one bike model (KES 150,000), the brief's template (15 % deposit, flat finance charge of 20 % of the
 * balance, 300 daily payments, Sunday rest, grace 1, late fee KES 20 capped 200 a month and 3,000 in all, 8 off-days a
 * month), one bike and one rider. The clock is a Monday, so the first payment is due on Tuesday.
 */
export async function seedWorld(db: Db, opts: WorldOptions = {}): Promise<World> {
  const ctx = ctxFor(db, fixedClock(opts.date ?? '2026-11-30'));
  updateFinancier(ctx, { name: 'Test Financier', place: 'Nowhere' });
  const modelId = saveModel(ctx, null, {
    name: 'Test Roadster',
    cashPriceKes: opts.price ?? 150_000,
    active: true,
  });
  const templateId = saveTemplate(ctx, null, { ...DAILY, ...opts.template });
  const bikeId = createBike(ctx, { modelId, plate: 'KMTA 100A' });
  const riderId = await createRider(ctx, PHONE_KEY, { name: 'Test Rider', phone: PHONE });
  return { ctx, riderId, modelId, bikeId, templateId };
}

/** Quote and confirm a contract the way the counter does. */
export async function makeContract(
  w: World,
  overrides: { riderId?: number; bikeId?: number; templateId?: number; phone?: string } = {},
) {
  const base = {
    riderId: overrides.riderId ?? w.riderId,
    bikeId: overrides.bikeId ?? w.bikeId,
    templateId: overrides.templateId ?? w.templateId,
  };
  const quote = await quoteContract(w.ctx, base);
  return createContract(w.ctx, PHONE_KEY, {
    ...base,
    summaryHash: quote.summaryHash,
    confirmPhone: overrides.phone ?? PHONE,
  });
}

let n = 0;
/** A unique source reference for a recorded payment. */
export const ref = (): string => `test:${(n += 1)}`;
