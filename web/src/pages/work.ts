import type { BikePapers } from '../../../server/domain/compliance.ts';
import type { CaseView } from '../../../server/domain/defaults.ts';
import type { ContractSummary, ExceptionView } from '../../../server/domain/reports.ts';
import { OUTCOME_LABEL, OUTCOMES, STAGES, nextStage } from '../../../shared/defaults.ts';
import { can } from '../../../shared/permissions.ts';
import { REMINDER_LABEL, type ReminderKind } from '../../../shared/reminders.ts';
import { formatDate, formatDateTime } from '../../../shared/time.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
  button,
  buildForm,
  copyText,
  dataTable,
  empty,
  money,
  notice,
  openDialog,
  pageHead,
  sectionTitle,
  status,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import type { RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings.ts';
import { paperDialog } from './contractActions.ts';

const refresh = () => window.dispatchEvent(new HashChangeEvent('hashchange'));

// ---- papers ----------------------------------------------------------------------------------

export async function papersPage(): Promise<RenderResult> {
  const P = S.papers;
  const me = current();
  const rows = await api.get<BikePapers[]>('/api/papers');
  const tone = (s: string) =>
    s === 'valid' ? 'ok' : s === 'expiring' ? 'warn' : s === 'lapsed' ? 'bad' : 'info';
  return {
    title: P.title,
    node: h(
      'div',
      { class: 'stack' },
      pageHead(P.title, P.lead),
      h('p', { class: 'hint' }, P.flagged),
      dataTable<BikePapers>({
        caption: P.caption,
        hideCaption: true,
        wide: true,
        rows,
        empty: empty('No bike is on a live contract.'),
        columns: [
          {
            label: P.rider,
            rowHeader: true,
            cell: (r) =>
              h('a', { href: `#/contracts/${r.contractId}` }, `${r.riderName} (${r.code})`),
          },
          { label: P.bike, cell: (r) => r.bike },
          ...[0, 1, 2].map((i) => ({
            label:
              rows[0]?.papers[i]?.label ??
              ['Insurance', 'Inspection sticker', 'Operating licence'][i] ??
              '',
            cell: (r: BikePapers) => {
              const p = r.papers[i];
              if (!p?.expiresOn || !p.status) return status('info', P.state.missing);
              return h(
                'span',
                null,
                status(
                  tone(p.status.state),
                  `${P.state[p.status.state]}, ${P.daysLeft(p.status.daysLeft)}`,
                ),
                h('span', { class: 'block muted nowrap' }, formatDate(p.expiresOn)),
              );
            },
          })),
          ...(me && can(me.user.role, 'compliance.record')
            ? [
                {
                  label: '',
                  cardLabel: 'Action',
                  cell: (r: BikePapers) =>
                    button(P.record, {
                      small: true,
                      onclick: () => paperDialog(r.contractId, refresh),
                    }),
                },
              ]
            : []),
        ],
      }),
    ),
  };
}

// ---- default cases ---------------------------------------------------------------------------

export async function casesPage(): Promise<RenderResult> {
  const C = S.cases;
  const me = current();
  const [cases, contracts] = await Promise.all([
    api.get<CaseView[]>('/api/cases'),
    api.get<ContractSummary[]>('/api/contracts?status=active'),
  ]);
  const eligible = contracts.filter((c) => c.daysLate >= 30 && !c.openCase);
  const isManager = me?.user.role === 'manager';

  const proposeDialog = (c: CaseView) => {
    const atDecision = c.stage === 'decision';
    const next = nextStage(c.stage);
    openDialog(atDecision ? C.proposeDecision : C.propose, (close) => [
      h(
        'p',
        { class: 'muted' },
        atDecision
          ? 'The decision is approved by a second manager.'
          : `The next stage is ${C.stages[next ?? 'decision']}. A manager other than you approves it.`,
      ),
      buildForm({
        name: atDecision ? C.proposeDecision : C.propose,
        submitLabel: atDecision ? C.proposeDecision : C.propose,
        cancel: { label: S.common.cancel, onclick: close },
        fields: [
          ...(atDecision
            ? [
                {
                  name: 'outcome',
                  label: C.outcome,
                  kind: 'select' as const,
                  required: true,
                  options: OUTCOMES.map((o) => ({ value: o, label: OUTCOME_LABEL[o] })),
                },
              ]
            : []),
          {
            name: 'note',
            label: C.proposeNote,
            kind: 'textarea',
            required: true,
            maxlength: 300,
            hint: S.common.noteHint,
          },
        ],
        onSubmit: async (v, key) => {
          await api.post(
            `/api/cases/${c.id}/propose`,
            { ...(atDecision ? { outcome: v.outcome } : {}), note: v.note },
            key,
          );
          close();
          toast('Proposed. It now waits for a second person.');
          refresh();
        },
      }).el,
    ]);
  };
  const decideDialog = (c: CaseView, approve: boolean) =>
    openDialog(approve ? C.approve : C.reject, (close) => [
      buildForm({
        name: approve ? C.approve : C.reject,
        submitLabel: approve ? C.approve : C.reject,
        cancel: { label: S.common.cancel, onclick: close },
        fields: [
          { name: 'note', label: S.common.note, kind: 'textarea', required: true, maxlength: 300 },
        ],
        onSubmit: async (v, key) => {
          await api.post(`/api/cases/${c.id}/decide`, { approve, note: v.note }, key);
          close();
          toast('Recorded.');
          refresh();
        },
      }).el,
    ]);

  const card = (c: CaseView) => {
    const idx = STAGES.indexOf(c.stage);
    const pendingLine = c.pending
      ? c.pending.outcome
        ? C.waitingOutcome(OUTCOME_LABEL[c.pending.outcome])
        : C.waitingStage(C.stages[c.pending.toStage ?? 'notice'])
      : '';
    const mine = c.pending?.byId === me?.user.id;
    return h(
      'article',
      { class: 'case stack-s', 'aria-label': `${c.riderName}, ${c.code}` },
      h('h2', null, h('a', { href: `#/contracts/${c.contractId}` }, c.riderName), ` · ${c.code}`),
      h(
        'ol',
        { class: 'stages', 'aria-label': C.stage },
        ...STAGES.map((s, i) =>
          h(
            'li',
            {
              class: i < idx || c.status === 'closed' ? 'done' : i === idx ? 'now' : '',
              ...(i === idx && c.status === 'open' ? { 'aria-current': 'step' } : {}),
            },
            C.stages[s],
            i === idx && c.status === 'open'
              ? h('span', { class: 'sr-only' }, ' (current stage)')
              : null,
          ),
        ),
      ),
      c.status === 'closed'
        ? notice('info', null, C.closedOutcome(c.outcome ? OUTCOME_LABEL[c.outcome] : ''))
        : null,
      c.pending
        ? notice('warn', C.waiting(c.pending.by), ` ${pendingLine} “${c.pending.note}”`)
        : null,
      c.status === 'open'
        ? h(
            'div',
            { class: 'cluster no-print' },
            !c.pending &&
              me &&
              can(me.user.role, 'default.propose') &&
              (c.stage !== 'decision' || isManager)
              ? button(c.stage === 'decision' ? C.proposeDecision : C.propose, {
                  small: true,
                  kind: 'primary',
                  onclick: () => proposeDialog(c),
                })
              : null,
            c.pending && isManager && !mine
              ? [
                  button(C.approve, {
                    small: true,
                    kind: 'primary',
                    onclick: () => decideDialog(c, true),
                  }),
                  button(C.reject, { small: true, onclick: () => decideDialog(c, false) }),
                ]
              : null,
            c.pending && mine ? h('span', { class: 'muted' }, C.youProposed) : null,
            c.pending && !isManager ? h('span', { class: 'muted' }, C.onlyManager) : null,
          )
        : null,
      h(
        'details',
        { class: 'fold' },
        h('summary', null, C.events),
        h(
          'ol',
          { class: 'plain' },
          ...c.events.map((e) =>
            h(
              'li',
              null,
              h('strong', null, C.kind[e.kind] ?? e.kind),
              ` · ${C.stages[e.stage]} · ${e.by} · `,
              h('span', { class: 'nowrap' }, formatDateTime(e.at)),
              e.note ? h('span', { class: 'block muted' }, e.note) : null,
              e.notice.length
                ? h(
                    'a',
                    { class: 'block', href: `#/notice/${c.contractId}/${e.id}` },
                    C.printNotice,
                  )
                : null,
            ),
          ),
        ),
      ),
    );
  };

  return {
    title: C.title,
    node: h(
      'div',
      { class: 'stack' },
      pageHead(C.title, C.lead),
      notice('info', null, C.noTracking),
      cases.length ? h('div', { class: 'stack' }, ...cases.map(card)) : empty(C.none),
      eligible.length
        ? h(
            'section',
            { class: 'stack-s' },
            sectionTitle(C.eligible),
            h('p', { class: 'muted' }, C.eligibleHint),
            h(
              'ul',
              { class: 'plain' },
              ...eligible.map((c) =>
                h(
                  'li',
                  null,
                  h('a', { href: `#/contracts/${c.id}` }, `${c.riderName} (${c.code})`),
                  ` · ${c.daysLate} days late · `,
                  money(c.outstandingKes),
                ),
              ),
            ),
          )
        : null,
    ),
  };
}

/** A notice from a case, on its own page so it prints cleanly. */
export async function noticePage(contractId: number, eventId: number): Promise<RenderResult> {
  const c = await api.get<CaseView | null>(`/api/contracts/${contractId}/case`);
  const e = c?.events.find((x) => x.id === eventId);
  return {
    title: S.cases.notice,
    node: h(
      'div',
      { class: 'stack sheet' },
      h(
        'div',
        { class: 'no-print cluster' },
        button(S.common.print, { kind: 'primary', onclick: () => window.print() }),
        h('a', { class: 'btn', href: '#/cases' }, S.common.back),
      ),
      h(
        'h1',
        { id: 'page-title', tabindex: '-1' },
        e ? `${S.cases.kind[e.kind] ?? e.kind}: ${S.cases.stages[e.stage]}` : 'Notice',
      ),
      ...(e?.notice ?? ['This notice does not exist.']).map((l) => h('p', null, l)),
      h('p', { class: 'sign-line' }, 'Received by: ____________________   Date: ____________'),
    ),
  };
}

// ---- exceptions ------------------------------------------------------------------------------

export async function exceptionsPage(): Promise<RenderResult> {
  const E = S.exceptions;
  const me = current();
  const canResolve = !!me && can(me.user.role, 'exception.resolve');
  const [open, resolved] = await Promise.all([
    api.get<ExceptionView[]>('/api/exceptions?status=open'),
    api.get<ExceptionView[]>('/api/exceptions?status=resolved'),
  ]);
  const act = (e: ExceptionView, action: 'apply' | 'dismiss' | 'refund', label: string) =>
    openDialog(`${E.resolveTitle}: ${label}`, (close) => [
      buildForm({
        name: label,
        submitLabel: label,
        cancel: { label: S.common.cancel, onclick: close },
        fields: [
          { name: 'note', label: E.resolveNote, kind: 'textarea', required: true, maxlength: 300 },
        ],
        onSubmit: async (v, key) => {
          await api.post(`/api/exceptions/${e.id}/resolve`, { action, note: v.note }, key);
          close();
          toast(E.done);
          refresh();
        },
      }).el,
    ]);
  const item = (e: ExceptionView) =>
    h(
      'article',
      { class: 'item stack-s' },
      h(
        'h2',
        null,
        E.kind[e.kind] ?? e.kind,
        e.contractCode
          ? h('span', null, ' · ', h('a', { href: `#/contracts/${e.contractId}` }, e.contractCode))
          : null,
      ),
      e.amountKes > 0
        ? h(
            'p',
            null,
            money(e.amountKes),
            e.mpesaReceipt ? ` · M-Pesa ${e.mpesaReceipt}` : '',
            e.phoneMasked ? ` · ${e.phoneMasked}` : '',
          )
        : null,
      h('p', { class: 'muted' }, e.details),
      h('h3', null, E.why),
      h('p', null, e.why),
      h('h3', null, E.steps),
      h('ul', null, ...e.steps.map((s) => h('li', null, s))),
      e.status !== 'open'
        ? h(
            'p',
            { class: 'muted' },
            `${e.status === 'dismissed' ? 'Dismissed' : 'Resolved'}: ${e.resolution}`,
          )
        : canResolve
          ? h(
              'div',
              { class: 'cluster no-print' },
              e.kind === 'gateway_review'
                ? button(E.apply, {
                    small: true,
                    kind: 'primary',
                    onclick: () => act(e, 'apply', E.apply),
                  })
                : null,
              e.kind === 'credit_held'
                ? button(E.refund, {
                    small: true,
                    kind: 'primary',
                    onclick: () => act(e, 'refund', E.refund),
                  })
                : null,
              e.kind !== 'insurance_lapsed'
                ? button(E.dismiss, { small: true, onclick: () => act(e, 'dismiss', E.dismiss) })
                : null,
              e.contractId
                ? h(
                    'a',
                    { class: 'btn btn--small', href: `#/contracts/${e.contractId}` },
                    S.common.open,
                  )
                : null,
            )
          : h('p', { class: 'muted' }, E.managerOnly),
    );
  return {
    title: E.title,
    node: h(
      'div',
      { class: 'stack' },
      pageHead(E.title, E.lead),
      h(
        'section',
        { class: 'stack' },
        sectionTitle(E.open),
        open.length ? h('div', { class: 'stack' }, ...open.map(item)) : empty(E.none),
      ),
      resolved.length
        ? h(
            'section',
            { class: 'stack' },
            sectionTitle(E.resolved),
            h('div', { class: 'stack' }, ...resolved.map(item)),
          )
        : null,
    ),
  };
}

// ---- drafted messages ------------------------------------------------------------------------

export async function remindersPage(): Promise<RenderResult> {
  const M = S.reminders;
  const rows = await api.get<
    {
      id: number;
      kind: ReminderKind;
      draftedOn: string;
      body: string;
      contractCode: string;
      riderName: string;
    }[]
  >('/api/reminders');
  return {
    title: M.title,
    node: h(
      'div',
      { class: 'stack' },
      pageHead(M.title, M.lead),
      dataTable({
        caption: M.caption,
        hideCaption: true,
        wide: true,
        rows,
        empty: empty(M.none),
        columns: [
          { label: M.kind, rowHeader: true, cell: (r) => REMINDER_LABEL[r.kind] },
          { label: M.contract, cell: (r) => `${r.riderName} (${r.contractCode})` },
          { label: M.text, cell: (r) => r.body },
          { label: M.on, cell: (r) => h('span', { class: 'nowrap' }, formatDate(r.draftedOn)) },
          {
            label: '',
            cardLabel: 'Action',
            cell: (r) =>
              button(M.copy, {
                small: true,
                onclick: async () => {
                  toast((await copyText(r.body)) ? M.copied : 'Select the text and copy it.');
                },
              }),
          },
        ],
      }),
    ),
  };
}
