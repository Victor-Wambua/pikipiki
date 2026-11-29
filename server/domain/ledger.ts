import { allocate, type AllocationLine } from '../../shared/allocation.ts';
import { ACCOUNTS } from '../../shared/accounts.ts';
import { nairobiDate } from '../../shared/time.ts';
import { all, get, insert, tx } from '../db/core.ts';
import { audit } from './audit.ts';
import type { Ctx } from './context.ts';
import { post } from './journal.ts';
import {
  feePositions,
  loadContract,
  receivableAccount,
  refreshStatus,
  slotPositions,
  toOpenFees,
  toOpenSlots,
  type ContractRow,
} from './contracts.ts';
import { conflict, notFound } from '../lib/errors.ts';

export type PaymentMethod = 'mpesa_prompt' | 'sandbox_test' | 'desk';

export interface RecordInput {
  contractId: number;
  amountKes: number;
  method: PaymentMethod;
  /** Unique per real-world payment: the same value never records twice. */
  sourceRef: string;
  mpesaReceipt?: string | null;
  /** The agent's own receipt-book number, for a payment taken at the desk. */
  deskRef?: string | null;
  payerMasked?: string | null;
  note?: string;
}

export interface RecordResult {
  paymentId: number;
  receiptNo: string;
  replayed: boolean;
  isTest: boolean;
  allocations: AllocationLine[];
  /** How the money divided: the bike, the finance charge, late fees. */
  toBikeKes: number;
  toChargeKes: number;
  toLateFeesKes: number;
  creditKes: number;
  completed: boolean;
}

export const receiptLabel = (series: string, no: number): string =>
  `${series}-${String(no).padStart(6, '0')}`;

function existingResult(ctx: Ctx, paymentId: number): RecordResult {
  const p = get<{ is_test: number; amount_kes: number }>(
    ctx.db,
    'SELECT is_test, amount_kes FROM payments WHERE id = ?',
    paymentId,
  ) as { is_test: number; amount_kes: number };
  const r = get<{ series: string; no: number }>(
    ctx.db,
    'SELECT series, no FROM receipts WHERE payment_id = ?',
    paymentId,
  ) as { series: string; no: number };
  const lines = all<{
    slot_id: number | null;
    fee_id: number | null;
    amount_kes: number;
    principal_kes: number;
    charge_kes: number;
  }>(
    ctx.db,
    'SELECT slot_id, fee_id, amount_kes, principal_kes, charge_kes FROM allocations WHERE payment_id = ?',
    paymentId,
  );
  const allocated = lines.reduce((s, l) => s + l.amount_kes, 0);
  return {
    paymentId,
    receiptNo: receiptLabel(r.series, r.no),
    replayed: true,
    isTest: p.is_test === 1,
    allocations: lines.map((l) => ({
      target: l.fee_id === null ? 'slot' : 'fee',
      id: (l.fee_id ?? l.slot_id) as number,
      amountKes: l.amount_kes,
      principalKes: l.principal_kes,
      chargeKes: l.charge_kes,
    })),
    toBikeKes: lines.reduce((s, l) => s + l.principal_kes, 0),
    toChargeKes: lines.reduce((s, l) => s + l.charge_kes, 0),
    toLateFeesKes: lines.filter((l) => l.fee_id !== null).reduce((s, l) => s + l.amount_kes, 0),
    creditKes: p.is_test === 1 ? 0 : p.amount_kes - allocated,
    completed: false,
  };
}

/**
 * Record money that has been confirmed: by the gateway (`mpesa_prompt`), or taken by an agent at the desk with their
 * own receipt-book number (`desk`). Idempotent: the same `sourceRef` (or the same M-Pesa receipt or desk number)
 * returns the first result and changes nothing. A sandbox test payment gets its own receipt series and never touches
 * a balance or the journal. Everything below happens in one transaction.
 */
export function recordPayment(ctx: Ctx, input: RecordInput): RecordResult {
  return tx(ctx.db, () => {
    const byRef = get<{ id: number }>(
      ctx.db,
      'SELECT id FROM payments WHERE source_ref = ?',
      input.sourceRef,
    );
    if (byRef) return existingResult(ctx, byRef.id);
    if (input.mpesaReceipt && input.method !== 'sandbox_test') {
      const byReceipt = get<{ id: number }>(
        ctx.db,
        'SELECT id FROM payments WHERE mpesa_receipt = ? AND is_test = 0',
        input.mpesaReceipt,
      );
      if (byReceipt) return existingResult(ctx, byReceipt.id);
    }
    if (input.deskRef) {
      const byDesk = get<{ id: number }>(
        ctx.db,
        'SELECT id FROM payments WHERE desk_ref = ?',
        input.deskRef,
      );
      if (byDesk) return existingResult(ctx, byDesk.id);
    }
    const contract = loadContract(ctx.db, input.contractId);
    const now = ctx.now();
    const today = nairobiDate(now);
    const isTest = input.method === 'sandbox_test';
    const paymentId = insert(
      ctx.db,
      `INSERT INTO payments (contract_id, amount_kes, method, is_test, source_ref, mpesa_receipt, desk_ref, payer_masked, received_at, recorded_by, note)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      contract.id,
      input.amountKes,
      input.method,
      isTest ? 1 : 0,
      input.sourceRef,
      input.mpesaReceipt ?? null,
      input.deskRef ?? null,
      input.payerMasked ?? null,
      now,
      ctx.actor.id,
      input.note ?? '',
    );
    const series = isTest ? 'T' : 'R';
    const no =
      (get<{ n: number | null }>(
        ctx.db,
        'SELECT MAX(no) AS n FROM receipts WHERE series = ?',
        series,
      )?.n ?? 0) + 1;
    insert(
      ctx.db,
      `INSERT INTO receipts (series, no, contract_id, payment_id, amount_kes, issued_at) VALUES (?,?,?,?,?,?)`,
      series,
      no,
      contract.id,
      paymentId,
      input.amountKes,
      now,
    );
    const receiptNo = receiptLabel(series, no);
    audit(ctx, isTest ? 'payment.test' : 'payment.record', 'payment', paymentId, {
      contractId: contract.id,
      amountKes: input.amountKes,
      method: input.method,
      receipt: receiptNo,
    });
    const none = {
      allocations: [] as AllocationLine[],
      toBikeKes: 0,
      toChargeKes: 0,
      toLateFeesKes: 0,
      creditKes: 0,
      completed: false,
    };
    if (isTest) return { paymentId, receiptNo, replayed: false, isTest, ...none };

    const live = contract.status === 'active' || contract.status === 'defaulted';
    const result = allocate({
      paymentKes: input.amountKes,
      today,
      fees: live ? toOpenFees(feePositions(ctx.db, contract.id)) : [],
      slots: live ? toOpenSlots(slotPositions(ctx.db, contract)) : [],
    });
    const account = receivableAccount(contract);
    for (const a of result.allocations)
      insert(
        ctx.db,
        `INSERT INTO allocations (payment_id, slot_id, fee_id, amount_kes, principal_kes, charge_kes, created_at)
         VALUES (?,?,?,?,?,?,?)`,
        paymentId,
        a.target === 'slot' ? a.id : null,
        a.target === 'fee' ? a.id : null,
        a.amountKes,
        a.principalKes,
        a.chargeKes,
        now,
      );
    if (result.creditKes > 0)
      insert(
        ctx.db,
        `INSERT INTO credits (contract_id, payment_id, kind, amount_kes, created_at) VALUES (?,?,?,?,?)`,
        contract.id,
        paymentId,
        'held',
        result.creditKes,
        now,
      );
    const allocated = input.amountKes - result.creditKes;
    post(ctx, {
      kind: 'payment',
      refType: 'payment',
      refId: paymentId,
      memo: `Receipt ${receiptNo}`,
      lines: [
        { account: ACCOUNTS.cash, side: 'D', amount: input.amountKes, contractId: contract.id },
        ...(allocated > 0
          ? [{ account, side: 'C' as const, amount: allocated, contractId: contract.id }]
          : []),
        ...(result.creditKes > 0
          ? [
              {
                account: ACCOUNTS.overpaid,
                side: 'C' as const,
                amount: result.creditKes,
                contractId: contract.id,
              },
            ]
          : []),
      ],
    });
    const completed = refreshStatus(ctx, contract.id);
    if (result.creditKes > 0 && !live)
      raiseCreditException(ctx, contract, paymentId, input, result.creditKes, 'closed');
    else if (result.creditKes > 0 && (completed || contract.status === 'completed'))
      raiseCreditException(ctx, contract, paymentId, input, result.creditKes, 'paid_off');
    return {
      paymentId,
      receiptNo,
      replayed: false,
      isTest,
      allocations: result.allocations,
      toBikeKes: result.allocations.reduce((s, a) => s + a.principalKes, 0),
      toChargeKes: result.allocations.reduce((s, a) => s + a.chargeKes, 0),
      toLateFeesKes: result.allocations
        .filter((a) => a.target === 'fee')
        .reduce((s, a) => s + a.amountKes, 0),
      creditKes: result.creditKes,
      completed,
    };
  });
}

function raiseCreditException(
  ctx: Ctx,
  contract: ContractRow,
  paymentId: number,
  input: RecordInput,
  creditKes: number,
  why: 'closed' | 'paid_off',
): void {
  insert(
    ctx.db,
    `INSERT INTO exceptions (kind, contract_id, source_ref, mpesa_receipt, amount_kes, raised_at, phone_masked, details, payment_id)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    'credit_held',
    contract.id,
    `credit:${input.sourceRef}`,
    input.mpesaReceipt ?? null,
    creditKes,
    ctx.now(),
    input.payerMasked ?? null,
    why === 'paid_off'
      ? `A payment arrived when nothing was owed on ${contract.code}, so KES ${creditKes.toLocaleString('en-KE')} is held for the rider.`
      : `A payment arrived on ${contract.code}, which is ${contract.status}, so KES ${creditKes.toLocaleString('en-KE')} is held for the rider.`,
    paymentId,
  );
  audit(ctx, 'exception.credit_held', 'contract', contract.id, { creditKes, paymentId });
}

/** The manager hands a held credit back (cash or M-Pesa outside this app) and records it here. */
export function refundCredit(ctx: Ctx, contractId: number, note: string): number {
  return tx(ctx.db, () => {
    const contract = loadContract(ctx.db, contractId);
    const payments = all<{ id: number; left: number }>(
      ctx.db,
      `SELECT p.id,
              p.amount_kes
                - COALESCE((SELECT SUM(amount_kes) FROM allocations WHERE payment_id = p.id), 0)
                - COALESCE((SELECT SUM(amount_kes) FROM credits WHERE payment_id = p.id AND kind = 'refunded'), 0) AS left
         FROM payments p WHERE p.contract_id = ? AND p.is_test = 0 ORDER BY p.received_at, p.id`,
      contractId,
    ).filter((p) => p.left > 0);
    const total = payments.reduce((s, p) => s + p.left, 0);
    if (total <= 0)
      throw conflict('There is no credit to hand back on this contract.', 'no_credit');
    for (const p of payments)
      insert(
        ctx.db,
        `INSERT INTO credits (contract_id, payment_id, kind, amount_kes, created_at) VALUES (?,?,?,?,?)`,
        contractId,
        p.id,
        'refunded',
        p.left,
        ctx.now(),
      );
    post(ctx, {
      kind: 'credit_refunded',
      refType: 'contract',
      refId: contractId,
      memo: `Overpayment handed back on ${contract.code}`,
      lines: [
        { account: ACCOUNTS.overpaid, side: 'D', amount: total, contractId },
        { account: ACCOUNTS.cash, side: 'C', amount: total, contractId },
      ],
    });
    audit(ctx, 'credit.refund', 'contract', contractId, {
      amountKes: total,
      note: note.slice(0, 200),
    });
    return total;
  });
}

/** A manager waives all that is still owed on one late fee, with a reason. */
export function waiveLateFee(ctx: Ctx, feeId: number, reason: string): number {
  return tx(ctx.db, () => {
    const fee = get<{ id: number; contract_id: number }>(
      ctx.db,
      'SELECT id, contract_id FROM fees WHERE id = ?',
      feeId,
    );
    if (!fee) throw notFound('We could not find that late fee.');
    const contract = loadContract(ctx.db, fee.contract_id);
    const pos = feePositions(ctx.db, contract.id).find((f) => f.id === feeId);
    if (!pos || pos.outstandingKes <= 0)
      throw conflict('That late fee is already paid or waived.', 'nothing_to_waive');
    insert(
      ctx.db,
      `INSERT INTO waivers (contract_id, fee_id, amount_kes, reason, created_by, created_at) VALUES (?,?,?,?,?,?)`,
      contract.id,
      feeId,
      pos.outstandingKes,
      reason,
      ctx.actor.id,
      ctx.now(),
    );
    post(ctx, {
      kind: 'waiver',
      refType: 'fee',
      refId: feeId,
      memo: `Late fee waived on ${contract.code}`,
      lines: [
        {
          account: ACCOUNTS.waivers,
          side: 'D',
          amount: pos.outstandingKes,
          contractId: contract.id,
        },
        {
          account: receivableAccount(contract),
          side: 'C',
          amount: pos.outstandingKes,
          contractId: contract.id,
        },
      ],
    });
    audit(ctx, 'fee.waive', 'fee', feeId, {
      contractId: contract.id,
      amountKes: pos.outstandingKes,
      reason,
    });
    refreshStatus(ctx, contract.id);
    return pos.outstandingKes;
  });
}
