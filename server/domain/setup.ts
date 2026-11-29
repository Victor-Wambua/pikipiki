import { validateRule } from '../../shared/lateFee.ts';
import { maskPhone, normalisePhone } from '../../shared/phone.ts';
import { validateReminder, type ReminderKind } from '../../shared/reminders.ts';
import { CADENCES, MAX_PAYMENTS, MIN_PAYMENTS, type Cadence } from '../../shared/schedule.ts';
import { all, get, insert, run, tx } from '../db/core.ts';
import { hmacHex } from '../lib/crypto.ts';
import { conflict, notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';

export interface FinancierInput {
  name: string;
  place: string;
}

export function updateFinancier(ctx: Ctx, f: FinancierInput): void {
  tx(ctx.db, () => {
    run(
      ctx.db,
      `INSERT INTO financiers (id, name, place) VALUES (1,?,?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, place = excluded.place`,
      f.name,
      f.place,
    );
    audit(ctx, 'financier.update', 'financier', 1, {});
  });
}

export const getFinancier = (ctx: Ctx) =>
  get<{ name: string; place: string }>(ctx.db, 'SELECT name, place FROM financiers WHERE id = 1') ??
  null;

export interface ModelInput {
  name: string;
  cashPriceKes: number;
  active: boolean;
}

export function saveModel(ctx: Ctx, id: number | null, m: ModelInput): number {
  return tx(ctx.db, () => {
    if (id === null) {
      const newId = insert(
        ctx.db,
        'INSERT INTO bike_models (name, cash_price_kes, active) VALUES (?,?,?)',
        m.name,
        m.cashPriceKes,
        m.active ? 1 : 0,
      );
      audit(ctx, 'model.create', 'bike_model', newId, { cashPriceKes: m.cashPriceKes });
      return newId;
    }
    if (!get(ctx.db, 'SELECT id FROM bike_models WHERE id = ?', id))
      throw notFound('We could not find that model.');
    // Contracts already agreed keep the price they were agreed at: they copy it, they do not point at it.
    run(
      ctx.db,
      'UPDATE bike_models SET name = ?, cash_price_kes = ?, active = ? WHERE id = ?',
      m.name,
      m.cashPriceKes,
      m.active ? 1 : 0,
      id,
    );
    audit(ctx, 'model.update', 'bike_model', id, {
      cashPriceKes: m.cashPriceKes,
      active: m.active,
    });
    return id;
  });
}

export interface TemplateInput {
  name: string;
  depositPercent: number;
  financeChargePercent: number;
  payments: number;
  cadence: Cadence;
  restWeekday: number | null;
  graceDays: number;
  lateFeeFlatKes: number;
  lateFeeCapMonthKes: number;
  lateFeeCapTotalKes: number;
  offDaysPerMonth: number;
  active: boolean;
}

export function validateTemplate(t: TemplateInput): { field: string; message: string } | null {
  if (!Number.isInteger(t.depositPercent) || t.depositPercent < 5 || t.depositPercent > 60)
    return {
      field: 'depositPercent',
      message: 'The deposit must be from 5% to 60% of the cash price.',
    };
  if (
    !Number.isInteger(t.financeChargePercent) ||
    t.financeChargePercent < 0 ||
    t.financeChargePercent > 40
  )
    return {
      field: 'financeChargePercent',
      message: 'The finance charge must be from 0% to 40% of the balance after the deposit.',
    };
  if (!Number.isInteger(t.payments) || t.payments < MIN_PAYMENTS || t.payments > MAX_PAYMENTS)
    return { field: 'payments', message: `Use from ${MIN_PAYMENTS} to ${MAX_PAYMENTS} payments.` };
  if (!CADENCES.includes(t.cadence))
    return { field: 'cadence', message: 'Choose daily or weekly.' };
  if (t.restWeekday !== null && (t.cadence !== 'daily' || t.restWeekday < 0 || t.restWeekday > 6))
    return { field: 'restWeekday', message: 'A rest day belongs to a daily contract only.' };
  if (!Number.isInteger(t.offDaysPerMonth) || t.offDaysPerMonth < 0 || t.offDaysPerMonth > 20)
    return { field: 'offDaysPerMonth', message: 'Allow from 0 to 20 off-days a month.' };
  const rule = validateRule({
    flatKes: t.lateFeeFlatKes,
    capMonthKes: t.lateFeeCapMonthKes,
    capTotalKes: t.lateFeeCapTotalKes,
    graceDays: t.graceDays,
  });
  if (rule) return { field: 'lateFeeFlatKes', message: rule };
  return null;
}

export function saveTemplate(ctx: Ctx, id: number | null, t: TemplateInput): number {
  const bad = validateTemplate(t);
  if (bad) throw unprocessable(bad.message, bad.field);
  const cols = [
    t.name,
    t.depositPercent,
    t.financeChargePercent,
    t.payments,
    t.cadence,
    t.restWeekday,
    t.graceDays,
    t.lateFeeFlatKes,
    t.lateFeeCapMonthKes,
    t.lateFeeCapTotalKes,
    t.offDaysPerMonth,
    t.active ? 1 : 0,
  ];
  return tx(ctx.db, () => {
    if (id === null) {
      const newId = insert(
        ctx.db,
        `INSERT INTO contract_templates (name, deposit_percent, finance_charge_percent, payments, cadence, rest_weekday,
           grace_days, late_fee_flat_kes, late_fee_cap_month_kes, late_fee_cap_total_kes, off_days_per_month, active)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        ...cols,
      );
      audit(ctx, 'template.create', 'template', newId, { name: t.name });
      return newId;
    }
    if (!get(ctx.db, 'SELECT id FROM contract_templates WHERE id = ?', id))
      throw notFound('We could not find that contract template.');
    // Contracts already agreed copied their terms; editing a template never changes them.
    run(
      ctx.db,
      `UPDATE contract_templates SET name = ?, deposit_percent = ?, finance_charge_percent = ?, payments = ?, cadence = ?,
         rest_weekday = ?, grace_days = ?, late_fee_flat_kes = ?, late_fee_cap_month_kes = ?, late_fee_cap_total_kes = ?,
         off_days_per_month = ?, active = ? WHERE id = ?`,
      ...cols,
      id,
    );
    audit(ctx, 'template.update', 'template', id, { name: t.name });
    return id;
  });
}

/** Create a rider. The number is stored as a keyed hash and a masked copy, never in the clear. */
export async function createRider(
  ctx: Ctx,
  phoneKey: string,
  input: { name: string; phone: string },
): Promise<number> {
  const phone = normalisePhone(input.phone);
  if (!phone) throw unprocessable('Enter a Safaricom number like 0712 345 678.', 'phone');
  const hash = await hmacHex(phoneKey, phone);
  return tx(ctx.db, () => {
    const dup = get<{ name: string; phone_masked: string }>(
      ctx.db,
      'SELECT name, phone_masked FROM riders WHERE phone_hash = ?',
      hash,
    );
    if (dup)
      throw conflict(
        `That number is already on file for ${dup.name} (${dup.phone_masked}). Open that rider instead of adding another.`,
        'duplicate_phone',
      );
    const id = insert(
      ctx.db,
      'INSERT INTO riders (name, phone_masked, phone_hash, created_at, created_by) VALUES (?,?,?,?,?)',
      input.name,
      maskPhone(phone),
      hash,
      ctx.now(),
      ctx.actor.id,
    );
    audit(ctx, 'rider.create', 'rider', id, { phone: maskPhone(phone) });
    return id;
  });
}

const PLATE = /^K[A-Z]{2,3} ?\d{3}[A-Z]$/;

/** Register a bike of a model. The plate is optional until the bike is registered, and is stored once. */
export function createBike(ctx: Ctx, input: { modelId: number; plate: string }): number {
  const plate = input.plate.trim().toUpperCase().replace(/\s+/g, ' ');
  if (plate !== '' && !PLATE.test(plate))
    throw unprocessable(
      'Use a plate like KMXX 123A, or leave it empty until the bike is registered.',
      'plate',
    );
  return tx(ctx.db, () => {
    if (!get(ctx.db, 'SELECT id FROM bike_models WHERE id = ? AND active = 1', input.modelId))
      throw notFound('Choose a bike model from the list.');
    if (plate !== '' && get(ctx.db, 'SELECT id FROM bikes WHERE plate = ?', plate))
      throw conflict('A bike with that plate is already on file.', 'duplicate_plate');
    const id = insert(
      ctx.db,
      'INSERT INTO bikes (model_id, plate, created_at, created_by) VALUES (?,?,?,?)',
      input.modelId,
      plate === '' ? null : plate,
      ctx.now(),
      ctx.actor.id,
    );
    audit(ctx, 'bike.create', 'bike', id, { modelId: input.modelId });
    return id;
  });
}

export function setReminderWording(ctx: Ctx, kind: ReminderKind, text: string): void {
  const bad = validateReminder(text);
  if (bad) throw unprocessable(bad, kind);
  tx(ctx.db, () => {
    run(
      ctx.db,
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      `reminder_${kind}`,
      text.trim(),
    );
    audit(ctx, 'reminder.edit', 'setting', kind);
  });
}

export const listModels = (ctx: Ctx) =>
  all<{ id: number; name: string; cash_price_kes: number; active: number }>(
    ctx.db,
    'SELECT id, name, cash_price_kes, active FROM bike_models ORDER BY active DESC, name',
  ).map((r) => ({
    id: r.id,
    name: r.name,
    cashPriceKes: r.cash_price_kes,
    active: r.active === 1,
  }));

export const listTemplates = (ctx: Ctx) =>
  all<{
    id: number;
    name: string;
    deposit_percent: number;
    finance_charge_percent: number;
    payments: number;
    cadence: Cadence;
    rest_weekday: number | null;
    grace_days: number;
    late_fee_flat_kes: number;
    late_fee_cap_month_kes: number;
    late_fee_cap_total_kes: number;
    off_days_per_month: number;
    active: number;
  }>(ctx.db, 'SELECT * FROM contract_templates ORDER BY active DESC, id').map((r) => ({
    id: r.id,
    name: r.name,
    depositPercent: r.deposit_percent,
    financeChargePercent: r.finance_charge_percent,
    payments: r.payments,
    cadence: r.cadence,
    restWeekday: r.rest_weekday,
    graceDays: r.grace_days,
    lateFeeFlatKes: r.late_fee_flat_kes,
    lateFeeCapMonthKes: r.late_fee_cap_month_kes,
    lateFeeCapTotalKes: r.late_fee_cap_total_kes,
    offDaysPerMonth: r.off_days_per_month,
    active: r.active === 1,
  }));

export const listRiders = (ctx: Ctx) =>
  all<{ id: number; name: string; phone_masked: string }>(
    ctx.db,
    'SELECT id, name, phone_masked FROM riders ORDER BY name',
  ).map((r) => ({ id: r.id, name: r.name, phoneMasked: r.phone_masked }));

/** Bikes with the contract they are on, if any, so the contract form offers only free ones. */
export const listBikes = (ctx: Ctx) =>
  all<{
    id: number;
    model_id: number;
    model: string;
    price: number;
    plate: string | null;
    code: string | null;
  }>(
    ctx.db,
    `SELECT b.id, b.model_id, m.name AS model, m.cash_price_kes AS price, b.plate,
            (SELECT c.code FROM contract_bikes cb JOIN contracts c ON c.id = cb.contract_id
              WHERE cb.bike_id = b.id AND c.status IN ('active','defaulted')
                AND cb.id = (SELECT MAX(id) FROM contract_bikes WHERE contract_id = c.id)) AS code
       FROM bikes b JOIN bike_models m ON m.id = b.model_id ORDER BY b.id`,
  ).map((r) => ({
    id: r.id,
    modelId: r.model_id,
    model: r.model,
    cashPriceKes: r.price,
    plate: r.plate,
    onContract: r.code,
  }));
