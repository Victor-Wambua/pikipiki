import type { ContractDetail } from '../../../server/domain/reports.ts';
import { DEMO_RIDER_PHONES } from '../../../shared/demo.ts';
import { can } from '../../../shared/permissions.ts';
import { formatDate, formatDateTime } from '../../../shared/time.ts';
import { api } from '../lib/api.ts';
import {
  button,
  kv,
  linkButton,
  money,
  notice,
  pageHead,
  sectionTitle,
  status,
} from '../lib/components.ts';
import { h, replace, type Child } from '../lib/dom.ts';
import { formatKes } from '../lib/format.ts';
import { payPanel } from '../lib/payPanel.ts';
import type { RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings.ts';
import {
  cancelDialog,
  contactDialog,
  deskPaymentDialog,
  offDaysDialog,
  openCaseDialog,
  paperDialog,
  promiseDialog,
  rescheduleDialog,
  swapDialog,
  waiveDialog,
} from './contractActions.ts';
import {
  agreementBlock,
  dayStrip,
  feesTable,
  hero,
  moneyWent,
  offDaySummary,
  papersTable,
  paymentsSection,
  pendingNote,
  requestsList,
  versionsBlock,
} from './contractParts.ts';

const C = S.contract;

const fold = (title: string, body: Child, open = false) =>
  h(
    'details',
    { class: 'fold', ...(open ? { open: true } : {}) },
    h('summary', null, title),
    h('div', { class: 'stack-s fold-body' }, body),
  );

/** One contract, for the rider who owns it and for staff. What is shown and what can be done follows the role, and the server checks it again. */
export async function contractPage(id: number): Promise<RenderResult> {
  const me = current();
  if (!me) throw new Error('Sign in first.');
  const role = me.user.role;
  const staff = role !== 'rider';
  const today = me.today;
  let d = await api.get<ContractDetail>(`/api/contracts/${id}`);

  const heroSlot = h('div');
  const rest = h('div', { class: 'stack' });
  const payHost = h('div');

  const live = () => d.contract.status === 'active' || d.contract.status === 'defaulted';
  const reload = async (): Promise<void> => {
    d = await api.get<ContractDetail>(`/api/contracts/${id}`);
    draw();
  };
  const toolbar = (): HTMLElement | null => {
    if (!live() || role === 'auditor') return null;
    const b: HTMLElement[] = [];
    if (can(role, 'pay.desk'))
      b.push(
        button(S.actions.deskPayment, {
          small: true,
          onclick: () => deskPaymentDialog(d, () => void reload()),
        }),
      );
    if (can(role, 'offday.request'))
      b.push(
        button(S.actions.offDays, {
          small: true,
          onclick: () => offDaysDialog(d, today, () => void reload()),
        }),
      );
    if (can(role, 'reschedule.request') && d.contract.status === 'active')
      b.push(
        button(S.actions.reschedule, {
          small: true,
          onclick: () => rescheduleDialog(d, () => void reload()),
        }),
      );
    if (can(role, 'follow.record')) {
      b.push(
        button(S.actions.contact, {
          small: true,
          onclick: () => contactDialog(d, () => void reload()),
        }),
      );
      b.push(
        button(S.actions.promise, {
          small: true,
          onclick: () => promiseDialog(d, today, () => void reload()),
        }),
      );
    }
    if (can(role, 'compliance.record'))
      b.push(
        button(S.actions.papers, {
          small: true,
          onclick: () => paperDialog(d.contract.id, () => void reload()),
        }),
      );
    if (
      can(role, 'default.open') &&
      d.contract.status === 'active' &&
      d.daysLate >= 30 &&
      !d.defaultCase?.status.startsWith('open')
    )
      b.push(
        button(S.actions.openCase, {
          small: true,
          onclick: () => openCaseDialog(d, () => void reload()),
        }),
      );
    if (can(role, 'bike.swap'))
      b.push(
        button(S.actions.swap, {
          small: true,
          onclick: () => void swapDialog(d, () => void reload()),
        }),
      );
    if (
      can(role, 'contract.cancel') &&
      d.contract.status === 'active' &&
      d.paymentList.length === 0 &&
      d.fees.length === 0
    )
      b.push(
        button(S.actions.cancel, {
          small: true,
          kind: 'danger',
          onclick: () => cancelDialog(d, () => void reload()),
        }),
      );
    return b.length
      ? h(
          'div',
          { class: 'cluster actions no-print', role: 'group', 'aria-label': S.actions.title },
          ...b,
        )
      : null;
  };

  function draw(): void {
    const canPay = live() && can(role, 'pay.start') && d.totals.outstandingKes > 0;
    replace(
      heroSlot,
      hero(
        d,
        staff,
        canPay && !staff
          ? () => {
              document.getElementById('pay-h')?.scrollIntoView({ block: 'start' });
              (
                document.querySelector('.pay-panel input[name=amount]') as HTMLElement | null
              )?.focus({ preventScroll: true });
            }
          : undefined,
      ),
    );
    const sections: Child[] = [];
    sections.push(pendingNote(d));
    if (d.contract.status === 'completed') {
      sections.push(
        notice(
          'ok',
          C.owned,
          ' ',
          h('a', { href: `#/contracts/${d.contract.id}/transfer` }, C.openTransfer),
        ),
      );
    }
    sections.push(toolbar());
    sections.push(dayStrip(d, today, staff));
    sections.push(moneyWent(d, staff));
    const req = requestsList(d);
    if (req)
      sections.push(
        h(
          'section',
          { class: 'stack-s' },
          h('h2', null, `${S.requests.title}`),
          offDaySummary(d),
          req,
        ),
      );
    else if (d.offDays.length)
      sections.push(
        h(
          'section',
          { class: 'stack-s' },
          h('h2', null, S.requests.kind.off_days),
          offDaySummary(d),
        ),
      );
    if (staff) {
      sections.push(followUp(d));
      sections.push(
        h('section', { class: 'stack-s' }, h('h2', null, S.papers.title), papersTable(d)),
      );
      if (d.defaultCase) sections.push(caseSummary(d));
    }
    sections.push(
      h(
        'section',
        { class: 'stack-s' },
        sectionTitle(C.payments, linkButton(C.statement, `#/contracts/${d.contract.id}/statement`)),
        paymentsSection(d),
      ),
    );
    sections.push(
      fold(
        C.fees,
        feesTable(
          d,
          can(role, 'fee.waive') ? (feeId) => waiveDialog(feeId, () => void reload()) : null,
        ),
        d.fees.some((f) => f.state === 'open'),
      ),
    );
    sections.push(termsBlock(d));
    sections.push(agreementBlock(d));
    sections.push(versionsBlock(d));
    replace(rest, ...sections);
  }

  if (live() && can(role, 'pay.start') && d.totals.outstandingKes > 0) {
    const panel = await payPanel({
      contractId: d.contract.id,
      owedKes: d.totals.outstandingKes,
      upToDateKes: d.upToDateKes,
      nextKes: d.next?.amountKes ?? 0,
      ...(me.demo && DEMO_RIDER_PHONES[d.contract.riderName]
        ? { demoPhoneHint: `Demo: any number like 0712 000 111 works with the simulator.` }
        : {}),
      onPaid: reload,
    });
    payHost.append(staff ? fold(S.pay.title, panel) : h('section', { class: 'panel' }, panel));
  }
  draw();

  const title = staff ? d.contract.riderName : d.contract.bike;
  const lead = staff
    ? `${d.contract.code} · ${d.contract.bike} · ${C.agreedOn.toLowerCase()} ${formatDate(d.contract.agreementDate)}`
    : `${d.contract.code} · ${C.agreedOn.toLowerCase()} ${formatDate(d.contract.agreementDate)}`;
  return {
    title,
    node: h(
      'div',
      { class: 'stack contract-page' },
      pageHead(title, lead, ...(staff ? [linkButton(C.backToList, '#/contracts')] : [])),
      heroSlot,
      payHost,
      rest,
    ),
  };
}

function termsBlock(d: ContractDetail): HTMLElement {
  const c = d.contract;
  return h(
    'details',
    { class: 'fold' },
    h('summary', null, 'The terms, in numbers'),
    h(
      'div',
      { class: 'fold-body' },
      kv([
        [C.rider, c.riderName],
        [C.phone, c.riderPhoneMasked],
        [C.bike, c.bike],
        [C.template, c.templateName],
        [C.cashPrice, money(c.cashPriceKes)],
        [`${C.deposit} (${c.depositPercent}%)`, money(c.depositKes)],
        [C.financeCharge, money(c.financeChargeKes)],
        [C.totalToPay, h('strong', null, money(c.totalToPayKes))],
        [
          'Payments after the deposit',
          `${c.payments}, ${c.cadence === 'daily' ? 'daily' : 'weekly'}`,
        ],
        ['Grace days', String(c.graceDays)],
        [
          'Late fee',
          `${formatKes(c.lateFeeFlatKes)} each, at most ${formatKes(c.lateFeeCapMonthKes)} a month and ${formatKes(c.lateFeeCapTotalKes)} in all`,
        ],
        ['Off-days allowed a month', String(c.offDaysPerMonth)],
        [C.scheduledEnd, formatDate(d.progress.scheduledEnd)],
      ]),
    ),
  );
}

function followUp(d: ContractDetail): HTMLElement {
  const contacts = d.contacts.length
    ? h(
        'ul',
        { class: 'plain' },
        ...d.contacts.map((c) =>
          h(
            'li',
            null,
            h('strong', null, S.actions.channels[c.channel]),
            ` · ${S.actions.outcomes[c.outcome]} · `,
            h('span', { class: 'nowrap' }, formatDateTime(c.at)),
            ` · ${c.by}`,
            c.note ? h('span', { class: 'muted' }, ` · ${c.note}`) : null,
          ),
        ),
      )
    : h('p', { class: 'muted' }, S.calls.noContact);
  const promises = d.promises.length
    ? h(
        'ul',
        { class: 'plain' },
        ...d.promises.map((p) =>
          h(
            'li',
            null,
            `${formatKes(p.amountKes)} by ${formatDate(p.promisedOn)} · `,
            status(
              p.status === 'kept' ? 'ok' : p.status === 'broken' ? 'bad' : 'info',
              p.status === 'kept'
                ? S.calls.promiseKept
                : p.status === 'broken'
                  ? S.calls.promiseBroken
                  : S.calls.promiseOpen,
            ),
            p.note ? h('span', { class: 'muted' }, ` · ${p.note}`) : null,
          ),
        ),
      )
    : h('p', { class: 'muted' }, S.calls.noPromise);
  return h(
    'section',
    { class: 'stack-s' },
    h('h2', null, 'Follow-up'),
    h('h3', null, 'Contacts'),
    contacts,
    h('h3', null, 'Promises to pay'),
    h('p', { class: 'hint' }, S.actions.promiseHint),
    promises,
  );
}

function caseSummary(d: ContractDetail): HTMLElement {
  const c = d.defaultCase;
  if (!c) return h('div');
  return h(
    'section',
    { class: 'stack-s' },
    h('h2', null, S.cases.title),
    h(
      'p',
      null,
      `${S.cases.stages[c.stage]}${c.status === 'closed' ? ` · ${S.cases.closed}` : ''} · `,
      h('a', { href: '#/cases' }, S.nav.cases),
    ),
    c.pending ? notice('warn', null, S.cases.waiting(c.pending.by)) : null,
  );
}
