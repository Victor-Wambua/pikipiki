import type { RequestRow } from '../../../server/domain/requests.ts';
import { formatDate, formatDateTime } from '../../../shared/time.ts';
import { can } from '../../../shared/permissions.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
  button,
  buildForm,
  dataTable,
  empty,
  notice,
  openDialog,
  pageHead,
  sectionTitle,
  status,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import type { RenderResult } from '../lib/router.ts';
import { current, role } from '../lib/session.ts';
import { S } from '../strings.ts';

const R = S.requests;

interface RequestView extends RequestRow {
  code?: string;
}

/** Off-days and schedule changes waiting for a person other than the one who asked. */
export async function requestsPage(): Promise<RenderResult> {
  const me = current();
  const [rows, contracts] = await Promise.all([
    api.get<RequestView[]>('/api/requests'),
    api.get<{ id: number; code: string; riderName: string }[]>('/api/contracts'),
  ]);
  const byId = new Map(contracts.map((c) => [c.id, c]));
  const refresh = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
  const decide = (r: RequestView, approve: boolean) =>
    openDialog(approve ? R.approveTitle : R.rejectTitle, (close) => [
      h('p', { class: 'muted' }, approve ? R.approveBody : R.rejectBody),
      buildForm({
        name: approve ? 'Approve' : 'Reject',
        submitLabel: approve ? S.common.approve : S.common.reject,
        cancel: { label: S.common.cancel, onclick: close },
        fields: [
          {
            name: 'note',
            label: S.common.note,
            hint: r.over_allowance ? 'Required when this passes the allowance.' : S.common.noteHint,
            kind: 'textarea',
            required: !approve || r.over_allowance === 1,
            maxlength: 300,
          },
        ],
        onSubmit: async (v, key) => {
          await api.post(`/api/requests/${r.id}/decide`, { approve, note: v.note }, key);
          close();
          toast(R.done);
          refresh();
        },
      }).el,
    ]);

  const canDecide = (r: RequestView) =>
    !!me && can(me.user.role, r.kind === 'off_days' ? 'offday.decide' : 'reschedule.decide');
  const pending = rows.filter((r) => r.status === 'pending');
  const done = rows.filter((r) => r.status !== 'pending');
  const table = (list: RequestView[], withActions: boolean) =>
    dataTable<RequestView>({
      caption: withActions ? R.pending : R.decided,
      hideCaption: true,
      wide: true,
      rows: list,
      empty: empty(R.none),
      columns: [
        {
          label: 'Rider',
          rowHeader: true,
          cell: (r) => {
            const c = byId.get(r.contract_id);
            return h(
              'a',
              { href: `#/contracts/${r.contract_id}` },
              c ? `${c.riderName} (${c.code})` : `Contract ${r.contract_id}`,
            );
          },
        },
        { label: 'Asking for', cell: (r) => R.kind[r.kind] ?? r.kind },
        {
          label: 'Details',
          cell: (r) =>
            r.kind === 'off_days'
              ? h(
                  'span',
                  null,
                  R.days(formatDate(r.from_date as string), formatDate(r.to_date as string)),
                  ` · ${S.actions.reasons[r.reason as 'garage']}`,
                  r.over_allowance ? h('span', { class: 'block' }, R.overAllowance) : null,
                  r.note ? h('span', { class: 'block muted' }, r.note) : null,
                )
              : h(
                  'span',
                  null,
                  R.spread(r.new_payments as number),
                  r.note ? h('span', { class: 'block muted' }, r.note) : null,
                ),
        },
        {
          label: R.askedBy,
          cell: (r) => h('span', { class: 'nowrap' }, formatDateTime(r.created_at)),
        },
        withActions
          ? {
              label: '',
              cardLabel: 'Decide',
              cell: (r) => {
                if (!canDecide(r)) return h('span', { class: 'muted' }, 'A manager decides this.');
                if (r.created_by === me?.user.id) return h('span', { class: 'muted' }, R.yours);
                return h(
                  'div',
                  { class: 'cluster' },
                  button(S.common.approve, {
                    small: true,
                    kind: 'primary',
                    onclick: () => decide(r, true),
                  }),
                  button(S.common.reject, { small: true, onclick: () => decide(r, false) }),
                );
              },
            }
          : {
              label: S.common.status,
              cell: (r) => status(r.status === 'approved' ? 'ok' : 'bad', R.status[r.status]),
            },
      ],
    });
  return {
    title: R.title,
    node: h(
      'div',
      { class: 'stack' },
      pageHead(R.title, R.lead),
      role() === 'auditor'
        ? notice('info', null, 'You can read these. An auditor does not decide.')
        : null,
      h('section', { class: 'stack-s' }, sectionTitle(R.pending), table(pending, true)),
      done.length
        ? h('section', { class: 'stack-s' }, sectionTitle(R.decided), table(done, false))
        : null,
    ),
  };
}
