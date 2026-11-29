/** Compliance dates for a bike: insurance, inspection and licence. Pure. */
import { daysBetween } from './time.ts';

export const PAPER_KINDS = ['insurance', 'inspection', 'licence'] as const;
export type PaperKind = (typeof PAPER_KINDS)[number];

export const PAPER_LABEL: Record<PaperKind, string> = {
  insurance: 'Insurance',
  inspection: 'Inspection sticker',
  licence: 'Operating licence',
};

/** A date this close to expiring is listed as "expiring". */
export const EXPIRING_DAYS = 30;
/** A reminder draft is made when this many days remain (and once more at the lapse). */
export const REMINDER_DAYS = [30, 14, 7] as const;

export type PaperState = 'valid' | 'expiring' | 'lapsed';

export interface PaperStatus {
  state: PaperState;
  /** Days left, 0 on the last valid day, negative once lapsed. */
  daysLeft: number;
}

/** A paper is valid through its expiry date; the day after it is lapsed. */
export function paperStatus(expiresOn: string, today: string): PaperStatus {
  const daysLeft = daysBetween(today, expiresOn);
  if (daysLeft < 0) return { state: 'lapsed', daysLeft };
  return { state: daysLeft <= EXPIRING_DAYS ? 'expiring' : 'valid', daysLeft };
}

export const PAPER_STATE_LABEL: Record<PaperState, string> = {
  valid: 'Valid',
  expiring: 'Expiring soon',
  lapsed: 'Lapsed',
};
