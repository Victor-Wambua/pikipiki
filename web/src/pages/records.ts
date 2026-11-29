import type { BooksReport } from '../../../server/domain/books.ts';
import type { TrialBalanceRow } from '../../../server/domain/journal.ts';
import { can } from '../../../shared/permissions.ts';
import { formatDate, formatDateTime } from '../../../shared/time.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import { button, buildForm, dataTable, empty, money, notice, pageHead } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import type { RenderResult } from '../lib/router.ts';
import { current, restore } from '../lib/session.ts';
import { S } from '../strings.ts';

const R = S.records;

interface AuditRow {
  id: number;
  at: number;
  actorName: string;
  actorRole: string;
  action: string;
  entity: string;
  entityId: string;
  detail: string;
}
interface DayRow {
  date: string;
  feesCount: number;
  feesTotalKes: number;
}

/** The record: books check, trial balance, audit log, day jobs, and (demo only) the labelled demo clock. */
export async function recordsPage(): Promise<RenderResult> {
  const me = current();
  const [books, audit, days] = await Promise.all([
    api.get<{ report: BooksReport; trialBalance: TrialBalanceRow[] }>('/api/books'),
    api.get<AuditRow[]>('/api/audit'),
    api.get<DayRow[]>('/api/days'),
  ]);
  const canClock = !!me && can(me.user.role, 'clock.set');
  const remountNav = () => window.dispatchEvent(new HashChangeEvent('hashchange'));

  const clock =
    canClock && me?.demo
      ? buildForm({
          name: R.clockTitle,
          submitLabel: R.clockGo,
          fields: [
            {
              name: 'days',
              label: R.clockDays,
              kind: 'int',
              required: true,
              min: 1,
              max: 120,
              value: 7,
            },
          ],
          onSubmit: async (v, key) => {
            const r = await api.post<{ today: string; offsetDays: number }>(
              '/api/demo/clock',
              { days: Number(v.days) },
              key,
            );
            await restore();
            toast(R.clockDone(formatDate(r.today)));
            // The header carries the demo-date label, so it is redrawn.
            document.dispatchEvent(new CustomEvent('pikipiki:session-changed'));
            remountNav();
          },
        })
      : null;
  const runDay = canClock
    ? buildForm({
        name: R.runDay,
        submitLabel: R.runDay,
        fields: [],
        extra: h('p', { class: 'hint' }, R.runDayHint),
        onSubmit: async (_v, key) => {
          const r = await api.post<{ feesAssessed: number }>('/api/day/run', {}, key);
          toast(R.ranDay(r.feesAssessed));
          remountNav();
        },
      })
    : null;

  return {
    title: R.title,
    node: h(
      'div',
      { class: 'stack' },
      pageHead(R.title, R.lead),
      h(
        'section',
        { class: 'stack-s', 'aria-labelledby': 'books-h' },
        h('h2', { id: 'books-h' }, R.books),
        books.report.ok
          ? notice('ok', null, R.booksOk(books.report.checks))
          : notice(
              'bad',
              R.booksBad,
              h('ul', null, ...books.report.problems.map((p) => h('li', null, p))),
            ),
        dataTable<TrialBalanceRow>({
          caption: R.trial,
          compact: true,
          rows: books.trialBalance,
          columns: [
            { label: R.account, rowHeader: true, cell: (r) => `${r.account} ${r.name}` },
            { label: R.debit, num: true, cell: (r) => money(r.debit) },
            { label: R.credit, num: true, cell: (r) => money(r.credit) },
          ],
        }),
      ),
      clock
        ? h(
            'section',
            { class: 'stack-s narrow' },
            h('h2', null, R.clockTitle),
            h('p', { class: 'muted' }, R.clockBody),
            clock.el,
          )
        : null,
      runDay ? h('section', { class: 'stack-s narrow' }, h('h2', null, R.runDay), runDay.el) : null,
      h(
        'section',
        { class: 'stack-s' },
        h('h2', null, R.days),
        dataTable<DayRow>({
          caption: R.days,
          hideCaption: true,
          compact: true,
          rows: days,
          empty: empty('No day job has run yet.'),
          columns: [
            { label: R.day, rowHeader: true, cell: (r) => formatDate(r.date) },
            {
              label: R.fees,
              num: true,
              cell: (r) => `${r.feesCount} (${money(r.feesTotalKes).textContent})`,
            },
          ],
        }),
      ),
      h(
        'section',
        { class: 'stack-s' },
        h('h2', null, R.audit),
        dataTable<AuditRow>({
          caption: R.audit,
          hideCaption: true,
          wide: true,
          rows: audit,
          columns: [
            {
              label: R.when,
              rowHeader: true,
              cell: (r) => h('span', { class: 'nowrap' }, formatDateTime(r.at)),
            },
            { label: R.who, cell: (r) => `${r.actorName} (${r.actorRole})` },
            { label: R.action, cell: (r) => h('span', { class: 'mono' }, r.action) },
            { label: R.what, cell: (r) => `${r.entity} ${r.entityId}` },
          ],
        }),
      ),
      h('div', { class: 'no-print' }, button(S.common.print, { onclick: () => window.print() })),
    ),
  };
}
