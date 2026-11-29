import type { Overview } from '../../../server/domain/reports.ts';
import { BUCKETS, BUCKET_LABEL } from '../../../shared/risk.ts';
import { formatDate } from '../../../shared/time.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import { button, copyText, dataTable, money, pageHead } from '../lib/components.ts';
import { h, type Child } from '../lib/dom.ts';
import { formatKes } from '../lib/format.ts';
import type { RenderResult } from '../lib/router.ts';
import { S } from '../strings.ts';

const D = S.dashboard;

const figure = (label: string, value: Child, hint?: Child, id?: string): HTMLElement =>
  h(
    'div',
    { class: 'figure' },
    h('p', { class: 'figure-label' }, label),
    h('p', { class: 'figure-value', ...(id ? { 'data-testid': id } : {}) }, value),
    hint ? h('p', { class: 'hint' }, hint) : null,
  );

/** The whole book: collected, collection rate, portfolio at risk by days late, yield, papers, off-days, what waits for a person. */
export async function dashboardPage(): Promise<RenderResult> {
  const [o, weekly] = await Promise.all([
    api.get<Overview>('/api/overview'),
    api.get<{ title: string; lines: string[] }>('/api/weekly'),
  ]);
  // The bar's width goes through the CSS object model: the page's content policy refuses a style attribute.
  const meter = (percent: number) => {
    const fill = h('span', { class: 'meter-fill' });
    fill.style.setProperty('--w', String(percent / 100));
    return h('span', { class: 'meter', role: 'img', 'aria-label': `${percent} percent` }, fill);
  };
  const text = `${weekly.title}\n${weekly.lines.join('\n')}`;
  return {
    title: D.title,
    node: h(
      'div',
      { class: 'stack' },
      pageHead(D.title, `${D.lead} As of ${formatDate(o.today)}.`),
      h(
        'div',
        { class: 'figures' },
        figure(
          D.contractsActive,
          String(o.contracts.active),
          `${o.contracts.completed} paid in full, ${o.contracts.defaulted} treated as defaulted.`,
          'active',
        ),
        figure(D.collectedToday, formatKes(o.collected.todayKes), undefined, 'today'),
        figure(D.collectedWeek, formatKes(o.collected.weekKes)),
        figure(D.collectedMonth, formatKes(o.collected.monthKes)),
        figure(
          D.scheduleRate(o.schedule.windowDays),
          `${o.schedule.ratePercent}%`,
          h(
            'span',
            null,
            D.scheduleRateHint(formatKes(o.schedule.paidKes), formatKes(o.schedule.dueKes)),
            meter(o.schedule.ratePercent),
          ),
          'rate',
        ),
        figure(
          D.atRisk,
          `${o.risk.atRiskPercent}%`,
          h(
            'span',
            null,
            D.atRiskHint(formatKes(o.risk.atRiskKes), formatKes(o.risk.totalOutstandingKes)),
            meter(o.risk.atRiskPercent),
          ),
          'par',
        ),
        figure(
          D.yield,
          `${o.yield.percent}%`,
          D.yieldHint(formatKes(o.yield.chargeCollectedKes), formatKes(o.yield.chargeDueKes)),
        ),
        figure(
          D.ridersAtRisk,
          String(o.ridersAtRisk),
          h('a', { href: '#/contracts' }, S.nav.contracts),
        ),
        figure(D.offDays, String(o.offDays.usedThisMonth), D.offDaysHint(o.offDays.contracts)),
        figure(
          D.papers,
          `${o.papers.lapsed + o.papers.expiring}`,
          h(
            'span',
            null,
            D.papersHint(o.papers.lapsed, o.papers.expiring, o.papers.missing),
            ' ',
            h('a', { href: '#/papers' }, S.nav.papers),
          ),
        ),
        figure(D.deskCash, formatKes(o.deskCash.weekKes), D.deskCashHint(o.deskCash.count)),
        figure(
          D.exceptions,
          String(o.exceptionsOpen + o.requestsPending + o.cases.open),
          h(
            'span',
            null,
            D.exceptionsHint(o.exceptionsOpen, o.requestsPending, o.cases.open),
            o.cases.waitingSecondPerson ? ` ${D.waitingSecond(o.cases.waitingSecondPerson)}` : '',
            ' ',
            h('a', { href: '#/exceptions' }, S.nav.exceptions),
          ),
          'waiting',
        ),
      ),
      h(
        'section',
        { class: 'stack-s', 'aria-labelledby': 'par-h' },
        h('h2', { id: 'par-h' }, D.buckets),
        dataTable<{ label: string; contracts: number; outstandingKes: number; percent: number }>({
          caption: D.bucketCaption,
          hideCaption: true,
          compact: true,
          rows: BUCKETS.map((b) => ({ label: BUCKET_LABEL[b], ...o.risk.buckets[b] })),
          columns: [
            { label: D.bucket, rowHeader: true, cell: (r) => r.label },
            { label: D.contracts, num: true, cell: (r) => String(r.contracts) },
            { label: D.outstanding, num: true, cell: (r) => money(r.outstandingKes) },
            { label: D.share, num: true, cell: (r) => `${r.percent}%` },
          ],
          footer: [
            h(
              'tr',
              null,
              h('th', { scope: 'row' }, D.totals),
              h(
                'td',
                { class: 'num' },
                String(BUCKETS.reduce((n, b) => n + o.risk.buckets[b].contracts, 0)),
              ),
              h('td', { class: 'num' }, money(o.risk.atRiskKes)),
              h('td', { class: 'num' }, `${o.risk.atRiskPercent}%`),
            ),
          ],
        }),
      ),
      h(
        'section',
        { class: 'stack-s', 'aria-labelledby': 'wk-h' },
        h('h2', { id: 'wk-h' }, D.weekly),
        h('p', { class: 'muted' }, D.weeklyHint),
        h('ul', { class: 'plain' }, ...weekly.lines.map((l) => h('li', null, l))),
        h(
          'div',
          { class: 'no-print' },
          button(D.copy, {
            small: true,
            onclick: async () =>
              toast((await copyText(text)) ? D.copied : 'Select the text and copy it.'),
          }),
        ),
      ),
    ),
  };
}
