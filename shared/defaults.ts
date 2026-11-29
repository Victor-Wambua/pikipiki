/**
 * The default process, as a small state machine. Pure. Every move needs a recorded human approval, and the person
 * who approves is never the person who proposed. Nothing here recovers, locks or tracks a bike (ADR 9).
 */
export const STAGES = ['reminder', 'notice', 'committee', 'decision'] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_LABEL: Record<Stage, string> = {
  reminder: 'Reminder',
  notice: 'Formal notice',
  committee: 'Committee review',
  decision: 'Decision',
};

export const OUTCOMES = ['restructure', 'withdraw', 'treat_as_defaulted'] as const;
export type Outcome = (typeof OUTCOMES)[number];

export const OUTCOME_LABEL: Record<Outcome, string> = {
  restructure: 'Restructure: keep the contract and agree a new schedule',
  withdraw: 'Withdraw: close the case, the contract continues unchanged',
  treat_as_defaulted: 'Treat as defaulted: record the balance as defaulted and stop late fees',
};

/** A case can only be opened when the oldest unpaid payment is this many days late. */
export const MIN_DAYS_LATE_TO_OPEN = 30;

/** The stage after this one, or null at the decision stage. */
export function nextStage(stage: Stage): Stage | null {
  const i = STAGES.indexOf(stage);
  return i >= 0 && i < STAGES.length - 1 ? (STAGES[i + 1] as Stage) : null;
}

/** The approver must be a different person from the proposer. */
export const approverAllowed = (proposedBy: number | null, approverId: number | null): boolean =>
  proposedBy !== null && approverId !== null && proposedBy !== approverId;

export interface NoticeFacts {
  riderName: string;
  contractCode: string;
  bikeLabel: string;
  outstandingKes: string;
  daysLate: number;
  financier: string;
  date: string;
}

/** What each notice says. Polite, specific, and honest about what the financier will and will not do. */
export function noticeText(stage: Stage, f: NoticeFacts): string[] {
  const head = `${f.financier}. Contract ${f.contractCode}, ${f.bikeLabel}. ${f.date}.`;
  const facts = `${f.riderName}, the oldest unpaid payment on your contract is ${f.daysLate} days late and ${f.outstandingKes} is outstanding.`;
  const contact =
    'You can pay by M-Pesa prompt in this app, or come to the office or call your agent to agree a new schedule.';
  if (stage === 'reminder')
    return [head, 'Friendly reminder.', facts, contact, 'No further step has been taken.'];
  if (stage === 'notice')
    return [
      head,
      'Formal notice.',
      facts,
      'This is the second written contact. If no payment or new schedule is agreed, the contract goes to the committee for review.',
      contact,
      'Nothing is taken from you by this notice. The financier does not track or lock your bike.',
    ];
  if (stage === 'committee')
    return [
      head,
      'Committee review.',
      facts,
      'The committee reviews the contract. You may bring or send an explanation, for example a garage week or an illness.',
      contact,
      'The committee records its decision in writing, and the decision needs two managers.',
    ];
  return [
    head,
    'Decision recorded.',
    facts,
    'The decision is in the contract record. Ask your agent for a written copy.',
    'This notice is not legal advice for either side.',
  ];
}
