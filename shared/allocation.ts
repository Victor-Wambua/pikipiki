/**
 * Allocation of one payment, pure. The rule is fixed and the same for everyone (docs/DECISIONS.md, ADR 4):
 *
 * 1. outstanding late fees, oldest first;
 * 2. payments due on or before today (the deposit is due on the agreement date), oldest first;
 * 3. payments still ahead, earliest first, so paying ahead shortens the days to own;
 * 4. whatever is left is credit: money received when nothing is owed. Nothing goes negative.
 *
 * Inside one payment slot money covers the price of the bike first and the finance charge second, so the
 * rider can be told how much of what they paid went to the bike and how much to the charge.
 */
export interface OpenFee {
  id: number;
  outstandingKes: number;
  /** Nairobi date the fee was assessed; orders fees oldest first. */
  assessedOn: string;
}
export interface OpenSlot {
  id: number;
  seq: number;
  dueDate: string;
  outstandingKes: number;
  principalKes: number;
  chargeKes: number;
  /** Already paid against this slot, before this payment. */
  paidKes: number;
}
export interface AllocationLine {
  target: 'fee' | 'slot';
  id: number;
  amountKes: number;
  /** For a slot: the part that covers the price of the bike. Always 0 for a fee. */
  principalKes: number;
  /** For a slot: the part that covers the finance charge. Always 0 for a fee. */
  chargeKes: number;
}
export interface AllocationResult {
  allocations: AllocationLine[];
  /** Money that goes to no fee or payment and is held as credit. */
  creditKes: number;
}

export interface AllocationInput {
  paymentKes: number;
  today: string;
  fees: OpenFee[];
  slots: OpenSlot[];
}

/** How an amount added to a slot divides: price first, then charge. `paidBefore` is what the slot already holds. */
export function splitSlotPayment(
  principalKes: number,
  paidBefore: number,
  addKes: number,
): { principalKes: number; chargeKes: number } {
  const principal = Math.max(0, Math.min(addKes, principalKes - paidBefore));
  return { principalKes: principal, chargeKes: addKes - principal };
}

export function allocate(input: AllocationInput): AllocationResult {
  if (!Number.isSafeInteger(input.paymentKes) || input.paymentKes < 0)
    throw new RangeError('A payment is a whole number of shillings, zero or more.');
  let left = input.paymentKes;
  const allocations: AllocationLine[] = [];
  const takeFee = (id: number, outstanding: number) => {
    const amountKes = Math.min(left, outstanding);
    if (amountKes > 0) {
      allocations.push({ target: 'fee', id, amountKes, principalKes: 0, chargeKes: 0 });
      left -= amountKes;
    }
  };
  const takeSlot = (s: OpenSlot) => {
    const amountKes = Math.min(left, s.outstandingKes);
    if (amountKes <= 0) return;
    const split = splitSlotPayment(s.principalKes, s.paidKes, amountKes);
    allocations.push({ target: 'slot', id: s.id, amountKes, ...split });
    left -= amountKes;
  };
  const fees = input.fees
    .filter((f) => f.outstandingKes > 0)
    .sort((a, b) => a.assessedOn.localeCompare(b.assessedOn) || a.id - b.id);
  for (const f of fees) takeFee(f.id, f.outstandingKes);

  const open = input.slots.filter((s) => s.outstandingKes > 0);
  const byDue = (a: OpenSlot, b: OpenSlot) => a.dueDate.localeCompare(b.dueDate) || a.seq - b.seq;
  for (const s of open.filter((x) => x.dueDate <= input.today).sort(byDue)) takeSlot(s);
  for (const s of open.filter((x) => x.dueDate > input.today).sort(byDue)) takeSlot(s);
  return { allocations, creditKes: left };
}

export const sumAllocated = (lines: AllocationLine[]): number =>
  lines.reduce((s, l) => s + l.amountKes, 0);
