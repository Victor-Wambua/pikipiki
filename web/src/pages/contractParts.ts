import type { ContractDetail } from '../../../server/domain/reports.ts';
import { PAPER_STATE_LABEL } from '../../../shared/compliance.ts';
import { formatDate, formatDateLong, formatDateTime } from '../../../shared/time.ts';
import { button, dataTable, empty, kv, money, notice, status } from '../lib/components.ts';
import { h, type Child } from '../lib/dom.ts';
import { formatKes, plural } from '../lib/format.ts';
import { S } from '../strings.ts';

const C = S.contract;

/** The one thing a rider came for: how many days until the bike is theirs, from the schedule and nothing else. */
export function hero(d: ContractDetail, staff: boolean, onPay?: () => void): HTMLElement {
  const owned = d.contract.status === 'completed';
  const t = d.totals;
  const behind = d.daysLate > 0;
  return h(
    'section',
    { class: 'hero', 'aria-labelledby': 'hero-h' },
    h(
      'div',
      { class: 'hero-main' },
      h('h2', { id: 'hero-h', class: 'hero-label' }, owned ? C.owned : C.daysToOwn),
      owned
        ? h('p', { class: 'hero-note' }, C.ownedLine)
        : h(
            'p',
            { class: 'hero-figure', 'data-testid': 'days-to-own' },
            h('span', { class: 'hero-num' }, String(d.progress.daysToOwn)),
            h('span', { class: 'hero-unit' }, d.progress.daysToOwn === 1 ? 'day' : 'days'),
          ),
      owned ? null : h('p', { class: 'hero-note' }, staff ? C.daysToOwnHintStaff : C.daysToOwnHint),
      !owned && d.progress.expectedFinish
        ? h(
            'p',
            { class: 'hero-date' },
            `${C.expected} `,
            h('strong', { class: 'nowrap' }, formatDateLong(d.progress.expectedFinish)),
          )
        : null,
      onPay && !owned ? button(S.pay.payNow, { kind: 'primary', onclick: onPay }) : null,
    ),
    h(
      'dl',
      { class: 'hero-side' },
      h(
        'div',
        null,
        h('dt', null, C.balance),
        h(
          'dd',
          { 'data-testid': 'balance' },
          h('span', { class: 'nowrap' }, formatKes(t.outstandingKes)),
        ),
      ),
      h(
        'div',
        null,
        h('dt', null, C.dueNow),
        h(
          'dd',
          { 'data-testid': 'due-now' },
          owned
            ? '—'
            : d.upToDateKes > 0
              ? h('span', { class: 'nowrap' }, formatKes(d.upToDateKes))
              : C.upToDate,
        ),
      ),
      h(
        'div',
        null,
        h('dt', null, C.nextPayment),
        h(
          'dd',
          null,
          d.next
            ? [
                h('span', { class: 'nowrap' }, `${formatKes(d.next.amountKes)},`),
                ' ',
                h('span', { class: 'nowrap' }, formatDate(d.next.date)),
              ]
            : C.nextNone,
        ),
      ),
      h(
        'div',
        null,
        h('dt', null, S.common.status),
        h(
          'dd',
          null,
          status(
            owned ? 'ok' : d.contract.status === 'defaulted' ? 'bad' : behind ? 'warn' : 'ok',
            behind && !owned ? C.behind(d.daysLate) : C.status[d.contract.status],
          ),
        ),
      ),
    ),
  );
}

/** Where the money went: bike, finance charge, late fees. The rider's question, answered with figures that add up. */
export function moneyWent(d: ContractDetail, staff: boolean): HTMLElement {
  const t = d.totals;
  return h(
    'section',
    { class: 'stack-s', 'aria-labelledby': 'went-h' },
    h('h2', { id: 'went-h' }, staff ? C.whereMoneyWentStaff : C.whereMoneyWent),
    kv([
      [C.toBike, money(t.paidToBikeKes)],
      [C.toCharge, money(t.paidChargeKes)],
      [C.toLateFees, money(t.paidLateFeesKes)],
      [C.paidSoFar, h('strong', null, money(t.paidKes))],
      ...(t.waivedKes > 0 ? ([[C.waived, money(t.waivedKes)]] as [string, Child][]) : []),
      [C.totalToPay, money(d.contract.totalToPayKes)],
    ]),
  );
}

interface DayRow {
  date: string;
  label: string;
  amountKes: number | null;
  state: string;
  tone: 'ok' | 'warn' | 'bad' | 'info';
}

const TONE: Record<string, DayRow['tone']> = {
  paid: 'ok',
  part: 'info',
  late: 'bad',
  due: 'warn',
  ahead: 'info',
  closed: 'info',
};

/** The next paying days as a list with a word on each (never colour alone), off-days included. */
export function dayStrip(d: ContractDetail, today: string, staff: boolean): HTMLElement {
  const slots = d.slots.filter((s) => s.kind === 'instalment' || s.outstandingKes > 0);
  const open = slots.filter((s) => s.state !== 'paid' && s.state !== 'closed');
  const rows: DayRow[] = [];
  const horizon = open.slice(0, 7).at(-1)?.dueDate ?? today;
  const lateOrNext = slots.filter(
    (s) => s.state === 'late' || s.state === 'due' || s.state === 'part' || s.state === 'ahead',
  );
  for (const s of lateOrNext.filter((x) => x.dueDate <= horizon))
    rows.push({
      date: s.dueDate,
      label: s.kind === 'deposit' ? C.depositRow : `Payment ${s.seq}`,
      amountKes: s.outstandingKes,
      state: C.dayStates[s.state],
      tone: TONE[s.state] ?? 'info',
    });
  for (const o of d.offDays.filter((x) => x.date >= today && x.date <= horizon))
    rows.push({ date: o.date, label: C.off, amountKes: null, state: C.off, tone: 'info' });
  rows.sort((a, b) => a.date.localeCompare(b.date));

  const table = (list: DayRow[]) =>
    dataTable<DayRow>({
      caption: staff ? C.daysStaff : C.days,
      hideCaption: true,
      compact: true,
      rows: list,
      empty: empty(C.nextNone),
      columns: [
        {
          label: 'Date',
          rowHeader: true,
          cell: (r) => h('span', { class: 'nowrap' }, formatDate(r.date)),
        },
        { label: 'What', cell: (r) => r.label },
        {
          label: 'Owed',
          num: true,
          cell: (r) =>
            r.amountKes === null ? '' : h('span', { class: 'nowrap' }, formatKes(r.amountKes)),
        },
        { label: 'State', cell: (r) => status(r.tone, r.state) },
      ],
    });
  const host = h('div', { class: 'stack-s' }, table(rows));
  const all: DayRow[] = d.slots
    .filter((s) => s.state !== 'closed')
    .map((s) => ({
      date: s.dueDate,
      label: s.kind === 'deposit' ? C.depositRow : `Payment ${s.seq}`,
      amountKes: s.amountKes,
      state: C.dayStates[s.state],
      tone: TONE[s.state] ?? 'info',
    }));
  let expanded = false;
  const toggle = button(C.showAllDays, {
    small: true,
    onclick: () => {
      expanded = !expanded;
      host.replaceChildren(table(expanded ? all : rows));
      host.append(toggle);
      toggle.textContent = expanded ? C.hideDays : C.showAllDays;
      toggle.setAttribute('aria-expanded', String(expanded));
    },
  });
  toggle.setAttribute('aria-expanded', 'false');
  host.append(toggle);
  return h(
    'section',
    { class: 'stack-s', 'aria-labelledby': 'days-h' },
    h('h2', { id: 'days-h' }, staff ? C.daysStaff : C.days),
    h('p', { class: 'muted' }, C.daysHint),
    host,
  );
}

const RECENT = 5;

/** The latest few payments in full; the older ones sit behind a control, so a long history does not make a phone page endless. */
export function paymentsSection(d: ContractDetail): HTMLElement {
  const recent = d.paymentList.slice(0, RECENT);
  const older = d.paymentList.slice(RECENT);
  return h(
    'div',
    { class: 'stack-s' },
    paymentsTable(recent, d.paymentList.length === 0),
    older.length
      ? h(
          'details',
          { class: 'fold' },
          h('summary', null, `Earlier payments (${older.length})`),
          h('div', { class: 'fold-body' }, paymentsTable(older, false)),
        )
      : null,
  );
}

function paymentsTable(rows: ContractDetail['paymentList'], none: boolean): HTMLElement {
  return dataTable({
    caption: C.payments,
    hideCaption: true,
    wide: true,
    rows,
    empty: none ? empty(C.noPayments) : h('span'),
    columns: [
      {
        label: C.receipt,
        rowHeader: true,
        cell: (p) => h('a', { class: 'row-link', href: `#/receipt/${p.id}` }, p.receiptNo),
      },
      { label: 'When', cell: (p) => h('span', { class: 'nowrap' }, formatDateTime(p.at)) },
      { label: 'How', cell: (p) => (p.isTest ? 'Sandbox test' : C.method[p.method]) },
      { label: 'Amount', num: true, cell: (p) => money(p.amountKes) },
      { label: 'Bike', num: true, cell: (p) => (p.isTest ? '—' : money(p.toBikeKes)) },
      { label: 'Charge', num: true, cell: (p) => (p.isTest ? '—' : money(p.toChargeKes)) },
      { label: 'Late fees', num: true, cell: (p) => (p.isTest ? '—' : money(p.toLateFeesKes)) },
    ],
  });
}

export function feesTable(d: ContractDetail, onWaive: ((id: number) => void) | null): HTMLElement {
  if (d.fees.length === 0) return empty(C.noFees, C.penalty);
  return h(
    'div',
    { class: 'stack-s' },
    dataTable({
      caption: C.fees,
      hideCaption: true,
      rows: d.fees,
      columns: [
        { label: 'For', rowHeader: true, cell: (f) => C.feeFor(f.slotSeq) },
        {
          label: 'Charged on',
          cell: (f) => h('span', { class: 'nowrap' }, formatDate(f.assessedOn)),
        },
        { label: 'Fee', num: true, cell: (f) => money(f.amountKes) },
        { label: 'Owed', num: true, cell: (f) => money(f.outstandingKes) },
        {
          label: 'State',
          cell: (f) => status(f.state === 'open' ? 'warn' : 'ok', C.feeState[f.state]),
        },
        ...(onWaive
          ? [
              {
                label: '',
                cardLabel: 'Action',
                cell: (f: ContractDetail['fees'][number]) =>
                  f.state === 'open'
                    ? button(C.waive, { small: true, onclick: () => onWaive(f.id) })
                    : '',
              },
            ]
          : []),
      ],
    }),
    h('p', { class: 'hint' }, C.penalty),
  );
}

export function papersTable(d: ContractDetail): HTMLElement {
  return dataTable({
    caption: S.papers.caption,
    hideCaption: true,
    rows: d.papers,
    columns: [
      { label: 'Paper', rowHeader: true, cell: (p) => p.label },
      {
        label: 'Expires',
        cell: (p) =>
          p.expiresOn ? h('span', { class: 'nowrap' }, formatDate(p.expiresOn)) : S.papers.none,
      },
      {
        label: 'State',
        cell: (p) =>
          p.status
            ? status(
                p.status.state === 'valid' ? 'ok' : p.status.state === 'expiring' ? 'warn' : 'bad',
                `${PAPER_STATE_LABEL[p.status.state]}, ${S.papers.daysLeft(p.status.daysLeft)}`,
              )
            : status('warn', S.papers.state.missing),
      },
    ],
  });
}

export function requestsList(d: ContractDetail): HTMLElement | null {
  if (d.requests.length === 0) return null;
  return h(
    'ul',
    { class: 'plain' },
    ...d.requests.map((r) =>
      h(
        'li',
        null,
        h('strong', null, S.requests.kind[r.kind] ?? r.kind),
        ': ',
        r.kind === 'off_days'
          ? S.requests.days(formatDate(r.from_date as string), formatDate(r.to_date as string))
          : S.requests.spread(r.new_payments as number),
        ' · ',
        status(
          r.status === 'approved' ? 'ok' : r.status === 'rejected' ? 'bad' : 'warn',
          S.requests.status[r.status],
        ),
        r.decision_note ? h('span', { class: 'muted' }, ` · ${r.decision_note}`) : null,
      ),
    ),
  );
}

export function offDaySummary(d: ContractDetail): Child {
  const upcoming = d.offDays.length;
  if (upcoming === 0) return null;
  return h(
    'p',
    { class: 'muted' },
    `${plural(d.offDays.length, 'off-day')} approved so far. ${d.offDaysThisMonth} this month of ${d.contract.offDaysPerMonth} allowed.`,
  );
}

export function agreementBlock(d: ContractDetail): HTMLElement {
  return h(
    'details',
    { class: 'fold' },
    h('summary', null, C.agreement),
    h('ol', { class: 'agreement' }, ...d.contract.agreementLines.map((l) => h('li', null, l))),
    h('p', { class: 'hint mono' }, `SHA-256 ${d.contract.agreementHash.slice(0, 16)}…`),
  );
}

export function versionsBlock(d: ContractDetail): HTMLElement {
  return h(
    'details',
    { class: 'fold' },
    h('summary', null, C.versions),
    h(
      'ol',
      { class: 'plain' },
      ...d.versions.map((v) =>
        h(
          'li',
          null,
          `${C.versionKind[v.kind] ?? v.kind} · ${formatDateTime(v.at)}${v.reason ? ` · ${v.reason}` : ''}`,
        ),
      ),
    ),
  );
}

export const pendingNote = (d: ContractDetail): HTMLElement | null =>
  d.pendingPayment ? notice('info', null, C.pendingPayment) : null;
