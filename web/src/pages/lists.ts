import type { CallListRow } from '../../../server/domain/followup.ts';
import type { ContractSummary } from '../../../server/domain/reports.ts';
import { formatDate, formatDateTime } from '../../../shared/time.ts';
import { api } from '../lib/api.ts';
import { dataTable, empty, money, pageHead, status } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { formatKes, plural } from '../lib/format.ts';
import type { RenderResult } from '../lib/router.ts';
import { S } from '../strings.ts';

const L = S.list;

const paperTone = (p: ContractSummary['papers']) =>
  p === 'valid' ? 'ok' : p === 'expiring' ? 'warn' : p === 'lapsed' ? 'bad' : 'info';

/** Every contract, searchable. A rider is sent straight to their own contract instead. */
export async function contractsPage(q: URLSearchParams): Promise<RenderResult> {
  const query = q.get('q') ?? '';
  const st = q.get('status') ?? '';
  const rows = await api.get<ContractSummary[]>(
    `/api/contracts?${new URLSearchParams({ ...(query ? { q: query } : {}), ...(st ? { status: st } : {}) })}`,
  );
  const form = h(
    'form',
    { class: 'filters-form no-print', role: 'search', 'aria-label': L.title },
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'q' }, L.searchLabel),
      h('input', {
        id: 'q',
        name: 'q',
        type: 'search',
        value: query,
        autocomplete: 'off',
        enterkeyhint: 'search',
      }),
    ),
    h(
      'div',
      { class: 'field' },
      h('label', { for: 'st' }, L.filterStatus),
      h(
        'select',
        { id: 'st', name: 'status' },
        ...[['', S.common.all], ...Object.entries(S.contract.status)].map(([v, label]) =>
          h('option', { value: v, selected: v === st }, label),
        ),
      ),
    ),
    h('button', { class: 'btn', type: 'submit' }, S.common.search),
  );
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const p = new URLSearchParams();
    if (f.get('q')) p.set('q', String(f.get('q')));
    if (f.get('status')) p.set('status', String(f.get('status')));
    location.hash = `#/contracts${p.size ? `?${p}` : ''}`;
  });
  return {
    title: L.title,
    node: h(
      'div',
      { class: 'stack' },
      pageHead(L.title, L.lead),
      form,
      dataTable<ContractSummary>({
        caption: L.caption,
        hideCaption: true,
        wide: true,
        rows,
        empty: empty(L.none, L.noneHint),
        columns: [
          {
            label: L.rider,
            rowHeader: true,
            cell: (c) => h('a', { href: `#/contracts/${c.id}` }, c.riderName),
          },
          { label: L.code, cell: (c) => c.code },
          { label: L.bike, cell: (c) => c.bike },
          { label: L.owed, num: true, cell: (c) => money(c.outstandingKes) },
          {
            label: L.late,
            cell: (c) =>
              c.status === 'active' || c.status === 'defaulted'
                ? status(
                    c.daysLate === 0 ? 'ok' : c.daysLate > 30 ? 'bad' : 'warn',
                    L.daysLate(c.daysLate),
                  )
                : status(c.status === 'completed' ? 'ok' : 'info', S.contract.status[c.status]),
          },
          {
            label: L.toOwn,
            num: true,
            cell: (c) => (c.status === 'completed' ? '0' : String(c.daysToOwn)),
          },
          { label: L.papers, cell: (c) => status(paperTone(c.papers), S.papers.state[c.papers]) },
        ],
      }),
    ),
  };
}

/** The agent's day: who is behind, the worst first, with what was said and what was promised. */
export async function callsPage(): Promise<RenderResult> {
  const rows = await api.get<CallListRow[]>('/api/calls');
  const C = S.calls;
  const total = rows.reduce((s, r) => s + r.overdueKes, 0);
  return {
    title: C.title,
    node: h(
      'div',
      { class: 'stack' },
      pageHead(C.title, C.lead),
      h(
        'p',
        { class: 'summary-line', 'data-testid': 'calls-summary' },
        C.summary(rows.length, formatKes(total)),
      ),
      dataTable<CallListRow>({
        caption: C.caption,
        hideCaption: true,
        wide: true,
        rows,
        empty: empty(C.empty, C.emptyHint),
        columns: [
          {
            label: S.list.rider,
            rowHeader: true,
            cell: (r) => h('a', { href: `#/contracts/${r.contractId}` }, r.riderName),
          },
          {
            label: C.daysLate,
            num: true,
            cell: (r) =>
              status(
                r.daysLate > 30 ? 'bad' : r.daysLate > 7 ? 'warn' : 'info',
                plural(r.daysLate, 'day'),
              ),
          },
          { label: C.overdue, num: true, cell: (r) => money(r.overdueKes) },
          {
            label: C.lastContact,
            cell: (r) =>
              r.lastContact
                ? `${S.actions.outcomes[r.lastContact.outcome]}, ${formatDateTime(r.lastContact.at).replace(' EAT', '')}`
                : C.noContact,
          },
          {
            label: C.promise,
            cell: (r) =>
              r.promise
                ? h(
                    'span',
                    null,
                    `${formatKes(r.promise.amountKes)} by ${formatDate(r.promise.promisedOn)} `,
                    status(
                      r.promise.status === 'kept'
                        ? 'ok'
                        : r.promise.status === 'broken'
                          ? 'bad'
                          : 'info',
                      r.promise.status === 'kept'
                        ? C.promiseKept
                        : r.promise.status === 'broken'
                          ? C.promiseBroken
                          : C.promiseOpen,
                    ),
                  )
                : C.noPromise,
          },
        ],
      }),
    ),
  };
}
