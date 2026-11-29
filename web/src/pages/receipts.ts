import type { ContractDetail } from '../../../server/domain/reports.ts';
import { formatDate, formatDateTime } from '../../../shared/time.ts';
import { api } from '../lib/api.ts';
import { button, dataTable, empty, kv, money } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatKes } from '../lib/format.ts';
import type { RenderResult } from '../lib/router.ts';
import { S } from '../strings.ts';

interface ReceiptView {
  id: number;
  receiptNo: string;
  at: number;
  amountKes: number;
  method: 'mpesa_prompt' | 'sandbox_test' | 'desk';
  isTest: boolean;
  mpesaReceipt: string | null;
  deskRef: string | null;
  toBikeKes: number;
  toChargeKes: number;
  toLateFeesKes: number;
  creditKes: number;
  financier: string;
  contractId: number;
  contractCode: string;
  riderName: string;
  bike: string;
  balanceNowKes: number;
  daysToOwnNow: number;
  asOf: string;
}

const R = S.receipt;

/** A receipt for one payment, where the money went, printable. */
export async function receiptPage(id: number): Promise<RenderResult> {
  const r = await api.get<ReceiptView>(`/api/payments/${id}/receipt`);
  return {
    title: `${R.title} ${r.receiptNo}`,
    node: h(
      'div',
      { class: 'stack sheet' },
      h(
        'div',
        { class: 'no-print cluster' },
        button(S.common.print, { kind: 'primary', onclick: () => window.print() }),
        h('a', { class: 'btn', href: `#/contracts/${r.contractId}` }, S.common.back),
      ),
      h('p', { class: 'sheet-shop' }, r.financier),
      h('h1', { id: 'page-title', tabindex: '-1' }, `${R.title} ${r.receiptNo}`),
      r.isTest ? h('p', { class: 'notice notice--warn' }, R.testNote) : null,
      kv([
        [R.date, formatDateTime(r.at)],
        [S.contract.rider, r.riderName],
        [S.contract.bike, r.bike],
        ['Contract', r.contractCode],
        [R.amount, h('strong', null, money(r.amountKes))],
        ...(r.mpesaReceipt
          ? ([[R.mpesa, h('span', { class: 'mono' }, r.mpesaReceipt)]] as [string, HTMLElement][])
          : []),
        ...(r.deskRef
          ? ([[R.deskRef, h('span', { class: 'mono' }, r.deskRef)]] as [string, HTMLElement][])
          : []),
        ['How', r.isTest ? 'Sandbox test' : S.contract.method[r.method]],
      ]),
      r.isTest
        ? null
        : h(
            'section',
            { class: 'stack-s' },
            h('h2', null, R.breakdown),
            kv([
              [S.contract.toBike, money(r.toBikeKes)],
              [S.contract.toCharge, money(r.toChargeKes)],
              [S.contract.toLateFees, money(r.toLateFeesKes)],
              ...(r.creditKes > 0
                ? ([[R.heldCredit, money(r.creditKes)]] as [string, HTMLElement][])
                : []),
            ]),
          ),
      r.isTest
        ? null
        : h(
            'section',
            { class: 'stack-s' },
            kv([
              [`${R.balanceNow} (${R.asOf} ${formatDate(r.asOf)})`, money(r.balanceNowKes)],
              [R.daysNow, String(r.daysToOwnNow)],
            ]),
          ),
    ),
  };
}

/** A plain statement: every payment and where it went, in a short table. */
export async function statementPage(id: number): Promise<RenderResult> {
  const d = await api.get<ContractDetail>(`/api/contracts/${id}`);
  const T = S.statementPage;
  const c = d.contract;
  return {
    title: `${T.title} ${c.code}`,
    node: h(
      'div',
      { class: 'stack sheet' },
      h(
        'div',
        { class: 'no-print cluster' },
        button(S.common.print, { kind: 'primary', onclick: () => window.print() }),
        h('a', { class: 'btn', href: `#/contracts/${c.id}` }, S.common.back),
      ),
      h('h1', { id: 'page-title', tabindex: '-1' }, `${T.title}: ${c.riderName}`),
      h('p', { class: 'muted' }, `${c.code} · ${c.bike} · ${T.lead}`),
      h(
        'section',
        { class: 'stack-s' },
        h('h2', null, T.summary),
        kv([
          [S.contract.totalToPay, money(c.totalToPayKes)],
          [S.contract.toBike, money(d.totals.paidToBikeKes)],
          [S.contract.toCharge, money(d.totals.paidChargeKes)],
          [S.contract.toLateFees, money(d.totals.paidLateFeesKes)],
          [S.contract.paidSoFar, h('strong', null, money(d.totals.paidKes))],
          [S.contract.balance, h('strong', null, money(d.totals.outstandingKes))],
          [S.contract.daysToOwn, String(d.progress.daysToOwn)],
        ]),
      ),
      d.paymentList.length === 0
        ? empty(S.contract.noPayments)
        : dataTable({
            caption: S.contract.payments,
            compact: true,
            rows: d.paymentList.filter((p) => !p.isTest),
            columns: [
              {
                label: 'Date',
                rowHeader: true,
                cell: (p) =>
                  h(
                    'span',
                    { class: 'nowrap' },
                    formatDate(new Date(p.at + 3 * 3_600_000).toISOString().slice(0, 10)),
                  ),
              },
              { label: 'Receipt', cell: (p) => p.receiptNo },
              { label: 'Amount', num: true, cell: (p) => money(p.amountKes) },
              { label: 'Bike', num: true, cell: (p) => money(p.toBikeKes) },
              { label: 'Charge', num: true, cell: (p) => money(p.toChargeKes) },
              { label: 'Fees', num: true, cell: (p) => money(p.toLateFeesKes) },
            ],
          }),
      d.fees.length
        ? h(
            'p',
            { class: 'muted' },
            `Late fees charged: ${formatKes(d.totals.lateFeesKes)}. Paid ${formatKes(d.totals.paidLateFeesKes)}, waived ${formatKes(d.totals.waivedKes)}.`,
          )
        : null,
    ),
  };
}

/** The ownership-transfer note, numbered and printable. */
export async function transferPage(id: number): Promise<RenderResult> {
  const d = await api.get<ContractDetail>(`/api/contracts/${id}`);
  const T = S.transferPage;
  const note = d.transferNote;
  return {
    title: T.title,
    node: h(
      'div',
      { class: 'stack sheet' },
      h(
        'div',
        { class: 'no-print cluster' },
        note ? button(S.common.print, { kind: 'primary', onclick: () => window.print() }) : null,
        h('a', { class: 'btn', href: `#/contracts/${d.contract.id}` }, S.common.back),
      ),
      note
        ? h(
            'div',
            { class: 'stack' },
            h('h1', { id: 'page-title', tabindex: '-1' }, T.title),
            ...note.lines.slice(1).map((l) => h('p', null, l)),
            h('p', { class: 'mono' }, note.lines[0] ?? ''),
            h('p', { class: 'hint' }, T.keep),
            h(
              'p',
              { class: 'sign-line' },
              'Financier: ____________________   Owner: ____________________',
            ),
          )
        : h(
            'div',
            { class: 'stack' },
            h('h1', { id: 'page-title', tabindex: '-1' }, T.title),
            h('p', null, T.notReady),
          ),
    ),
  };
}
