import {
  PAPER_KINDS,
  PAPER_LABEL,
  paperStatus,
  type PaperKind,
  type PaperStatus,
} from '../../shared/compliance.ts';
import { daysBetween, isDate, nairobiDate } from '../../shared/time.ts';
import { all, get, insert, run, tx } from '../db/core.ts';
import { notFound, unprocessable } from '../lib/errors.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { bikeLabel, currentBike, type ContractRow } from './contracts.ts';
import { latestPapers } from './day.ts';

export interface PaperView {
  kind: PaperKind;
  label: string;
  expiresOn: string | null;
  status: PaperStatus | null;
}

export interface BikePapers {
  bikeId: number;
  contractId: number;
  code: string;
  riderName: string;
  bike: string;
  papers: PaperView[];
  /** The worst state across the papers, for sorting and the dashboard count. */
  worst: 'lapsed' | 'expiring' | 'valid' | 'missing';
}

/** Dates may be a little in the past (what is printed on a sticker) or years ahead, and nothing else. */
const PAST_DAYS = 800;
const AHEAD_DAYS = 365 * 4;

export function recordPaper(
  ctx: Ctx,
  input: { bikeId: number; kind: PaperKind; expiresOn: string },
): void {
  tx(ctx.db, () => {
    if (!get(ctx.db, 'SELECT id FROM bikes WHERE id = ?', input.bikeId))
      throw notFound('We could not find that bike.');
    if (!(PAPER_KINDS as readonly string[]).includes(input.kind))
      throw unprocessable('Choose insurance, inspection or licence.', 'kind');
    const today = nairobiDate(ctx.now());
    if (!isDate(input.expiresOn)) throw unprocessable('Use a date like 2027-03-14.', 'expiresOn');
    const delta = daysBetween(today, input.expiresOn);
    if (delta < -PAST_DAYS || delta > AHEAD_DAYS)
      throw unprocessable(
        'That date is too far away to be right. Check the paper again.',
        'expiresOn',
      );
    insert(
      ctx.db,
      'INSERT INTO compliance_dates (bike_id, kind, expires_on, recorded_by, recorded_at) VALUES (?,?,?,?,?)',
      input.bikeId,
      input.kind,
      input.expiresOn,
      ctx.actor.id,
      ctx.now(),
    );
    audit(ctx, 'paper.record', 'bike', input.bikeId, {
      kind: input.kind,
      expiresOn: input.expiresOn,
    });
    if (input.kind === 'insurance' && input.expiresOn >= today) {
      const open = all<{ id: number; source_ref: string }>(
        ctx.db,
        `SELECT e.id, e.source_ref FROM exceptions e WHERE e.kind = 'insurance_lapsed' AND e.status = 'open'
            AND e.source_ref LIKE ?`,
        `ins:${input.bikeId}:%`,
      );
      for (const e of open) {
        run(
          ctx.db,
          `UPDATE exceptions SET status = 'resolved', resolution = ?, resolved_by = ?, resolved_at = ? WHERE id = ?`,
          `New insurance date recorded: ${input.expiresOn}.`,
          ctx.actor.id,
          ctx.now(),
          e.id,
        );
        audit(ctx, 'exception.resolve', 'exception', e.id, { reason: 'insurance_recorded' });
      }
    }
  });
}

/** Every bike on a live contract with its newest paper dates. */
export function papersOverview(ctx: Ctx): BikePapers[] {
  const today = nairobiDate(ctx.now());
  const out: BikePapers[] = [];
  for (const c of all<ContractRow & { rider_name: string }>(
    ctx.db,
    `SELECT c.*, r.name AS rider_name FROM contracts c JOIN riders r ON r.id = c.rider_id
      WHERE c.status IN ('active','defaulted') ORDER BY c.id`,
  )) {
    const bike = currentBike(ctx.db, c.id);
    const have = latestPapers(ctx, bike.bikeId);
    const papers: PaperView[] = PAPER_KINDS.map((kind) => {
      const p = have.find((x) => x.kind === kind);
      return {
        kind,
        label: PAPER_LABEL[kind],
        expiresOn: p?.expires_on ?? null,
        status: p ? paperStatus(p.expires_on, today) : null,
      };
    });
    const states = papers.map((p) => p.status?.state ?? 'missing');
    out.push({
      bikeId: bike.bikeId,
      contractId: c.id,
      code: c.code,
      riderName: c.rider_name,
      bike: bikeLabel(bike),
      papers,
      worst: states.includes('lapsed')
        ? 'lapsed'
        : states.includes('expiring')
          ? 'expiring'
          : states.includes('missing')
            ? 'missing'
            : 'valid',
    });
  }
  const rank = { lapsed: 0, expiring: 1, missing: 2, valid: 3 } as const;
  return out.sort((a, b) => rank[a.worst] - rank[b.worst] || a.code.localeCompare(b.code));
}

export function papersOfBike(ctx: Ctx, bikeId: number): PaperView[] {
  const today = nairobiDate(ctx.now());
  const have = latestPapers(ctx, bikeId);
  return PAPER_KINDS.map((kind) => {
    const p = have.find((x) => x.kind === kind);
    return {
      kind,
      label: PAPER_LABEL[kind],
      expiresOn: p?.expires_on ?? null,
      status: p ? paperStatus(p.expires_on, today) : null,
    };
  });
}
