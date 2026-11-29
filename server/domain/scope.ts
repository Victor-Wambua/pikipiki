import { get } from '../db/core.ts';
import { forbidden, notFound } from '../lib/errors.ts';
import type { Ctx } from './context.ts';

/**
 * A rider sees their own contracts and nothing else. Staff see every contract. The same answer ("we could not
 * find that") is given for a contract that does not exist and one that belongs to someone else, so ids
 * cannot be probed.
 */
export function assertContract(ctx: Ctx, contractId: number): void {
  const row = get<{ rider_id: number }>(
    ctx.db,
    'SELECT rider_id FROM contracts WHERE id = ?',
    contractId,
  );
  if (!row) throw notFound('We could not find that contract.');
  if (ctx.actor.role === 'rider' && row.rider_id !== ctx.actor.riderId)
    throw notFound('We could not find that contract.');
}

export function assertRider(ctx: Ctx, riderId: number): void {
  if (ctx.actor.role === 'rider' && riderId !== ctx.actor.riderId)
    throw forbidden('You can only see your own details.');
}

/** The rider id a rider may see, or null for staff (no limit). */
export const riderScope = (ctx: Ctx): number | null =>
  ctx.actor.role === 'rider' ? (ctx.actor.riderId ?? -1) : null;
