import type { ContractDetail } from '../../../server/domain/reports.ts';
import { PAPER_KINDS, PAPER_LABEL } from '../../../shared/compliance.ts';
import { parseKes } from '../../../shared/money.ts';
import { addDays } from '../../../shared/time.ts';
import { api, ApiError } from '../lib/api.ts';
import { announce, toast } from '../lib/announce.ts';
import { buildForm, openDialog } from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import { plural } from '../lib/format.ts';
import { S } from '../strings.ts';

const A = S.actions;

type Done = () => void;

function formDialog(
  title: string,
  intro: string | null,
  make: (close: () => void) => ReturnType<typeof buildForm>,
): void {
  openDialog(title, (close) => {
    const f = make(close);
    return [intro ? h('p', { class: 'muted' }, intro) : null, f.el];
  });
}

export function deskPaymentDialog(d: ContractDetail, onDone: Done, preset?: number): void {
  formDialog(A.deskPayment, A.deskHint, (close) =>
    buildForm({
      name: 'Record cash at the desk',
      submitLabel: S.common.save,
      cancel: { label: S.common.cancel, onclick: close },
      fields: [
        {
          name: 'amountKes',
          label: A.deskAmount,
          kind: 'kes',
          required: true,
          min: 1,
          value: preset ?? '',
          enterkeyhint: 'next',
        },
        {
          name: 'deskRef',
          label: A.deskRef,
          hint: A.deskRefHint,
          required: true,
          maxlength: 30,
          autocomplete: 'off',
          enterkeyhint: 'done',
          validate: (v) =>
            /^[A-Za-z0-9._:-]{3,30}$/.test(v) ? null : 'Use 3 to 30 letters, digits or . _ : -',
        },
      ],
      onSubmit: async (v, key) => {
        const r = await api.post<{ receiptNo: string }>(
          `/api/contracts/${d.contract.id}/desk-payment`,
          { amountKes: parseKes(v.amountKes as string), deskRef: v.deskRef },
          key,
        );
        close();
        toast(A.deskDone(r.receiptNo));
        onDone();
      },
    }),
  );
}

export function contactDialog(d: ContractDetail, onDone: Done): void {
  formDialog(A.contact, null, (close) =>
    buildForm({
      name: 'Record a contact',
      submitLabel: S.common.save,
      cancel: { label: S.common.cancel, onclick: close },
      fields: [
        {
          name: 'channel',
          label: A.contactChannel,
          kind: 'select',
          required: true,
          options: Object.entries(A.channels).map(([value, label]) => ({ value, label })),
        },
        {
          name: 'outcome',
          label: A.contactOutcome,
          kind: 'select',
          required: true,
          options: Object.entries(A.outcomes).map(([value, label]) => ({ value, label })),
        },
        { name: 'note', label: S.common.note, kind: 'textarea', maxlength: 300 },
      ],
      onSubmit: async (v, key) => {
        await api.post(
          `/api/contracts/${d.contract.id}/contacts`,
          { channel: v.channel, outcome: v.outcome, note: v.note },
          key,
        );
        close();
        toast('Recorded.');
        onDone();
      },
    }),
  );
}

export function promiseDialog(d: ContractDetail, today: string, onDone: Done): void {
  formDialog(A.promise, A.promiseHint, (close) =>
    buildForm({
      name: 'Record a promise',
      submitLabel: S.common.save,
      cancel: { label: S.common.cancel, onclick: close },
      fields: [
        {
          name: 'promisedOn',
          label: A.promiseOn,
          kind: 'date',
          required: true,
          value: addDays(today, 1),
        },
        { name: 'amountKes', label: A.promiseAmount, kind: 'kes', required: true, min: 1 },
        { name: 'note', label: S.common.note, kind: 'textarea', maxlength: 200 },
      ],
      onSubmit: async (v, key) => {
        await api.post(
          `/api/contracts/${d.contract.id}/promises`,
          { promisedOn: v.promisedOn, amountKes: parseKes(v.amountKes as string), note: v.note },
          key,
        );
        close();
        toast('Recorded.');
        onDone();
      },
    }),
  );
}

interface Preview {
  days: number;
  overAllowance: boolean;
  allowedPerMonth: number;
  usedThisMonth: number;
}

export function offDaysDialog(d: ContractDetail, today: string, onDone: Done): void {
  openDialog(A.offDays, (close) => {
    const preview = h('p', { class: 'what-if', 'aria-live': 'polite' });
    const f = buildForm({
      name: 'Report off-days',
      submitLabel: 'Send',
      cancel: { label: S.common.cancel, onclick: close },
      fields: [
        { name: 'from', label: A.offFrom, kind: 'date', required: true, value: today },
        { name: 'to', label: A.offTo, kind: 'date', required: true, value: today },
        {
          name: 'reason',
          label: A.offReason,
          kind: 'select',
          required: true,
          options: Object.entries(A.reasons).map(([value, label]) => ({ value, label })),
        },
        { name: 'note', label: S.common.note, kind: 'textarea', maxlength: 300 },
      ],
      extra: preview,
      onSubmit: async (v, key) => {
        await api.post(
          `/api/contracts/${d.contract.id}/off-days`,
          { from: v.from, to: v.to, reason: v.reason, note: v.note },
          key,
        );
        close();
        toast(A.offSent);
        onDone();
      },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(timer);
      const v = f.values();
      if (!v.from || !v.to || v.to < v.from) {
        preview.textContent = '';
        return;
      }
      timer = setTimeout(async () => {
        try {
          const p = await api.get<Preview>(
            `/api/contracts/${d.contract.id}/off-days/preview?from=${v.from}&to=${v.to}`,
          );
          preview.textContent =
            p.days === 0
              ? A.offNothing
              : `${A.offPreview(p.days, p.allowedPerMonth, p.usedThisMonth)}${p.overAllowance ? ` ${A.offOver}` : ''}`;
        } catch (e) {
          preview.textContent = e instanceof ApiError ? e.message : '';
        }
      }, 250);
    };
    f.el.addEventListener('change', update);
    f.el.addEventListener('input', update);
    update();
    return [h('p', { class: 'muted' }, A.offDaysHint), f.el];
  });
}

export function rescheduleDialog(d: ContractDetail, onDone: Done): void {
  const left = d.progress.unpaidPayments;
  formDialog(A.reschedule, A.rescheduleHint, (close) =>
    buildForm({
      name: 'Ask for more time',
      submitLabel: 'Send',
      cancel: { label: S.common.cancel, onclick: close },
      fields: [
        {
          name: 'newPayments',
          label: A.rescheduleCount,
          kind: 'int',
          required: true,
          min: left,
          max: Math.min(left * 2, 730),
          value: Math.min(left + Math.ceil(left / 4), left * 2),
          hint: `Now ${plural(left, 'payment')} ${left === 1 ? 'is' : 'are'} left.`,
        },
        { name: 'note', label: S.common.note, kind: 'textarea', maxlength: 300 },
      ],
      onSubmit: async (v, key) => {
        await api.post(
          `/api/contracts/${d.contract.id}/reschedule`,
          { newPayments: Number(v.newPayments), note: v.note },
          key,
        );
        close();
        toast(A.rescheduleSent);
        onDone();
      },
    }),
  );
}

export function paperDialog(contractId: number, onDone: Done): void {
  formDialog(A.papers, null, (close) =>
    buildForm({
      name: 'Record a paper date',
      submitLabel: S.common.save,
      cancel: { label: S.common.cancel, onclick: close },
      fields: [
        {
          name: 'kind',
          label: A.paperKind,
          kind: 'select',
          required: true,
          options: PAPER_KINDS.map((k) => ({ value: k, label: PAPER_LABEL[k] })),
        },
        { name: 'expiresOn', label: A.paperDate, kind: 'date', required: true },
      ],
      onSubmit: async (v, key) => {
        await api.post(
          `/api/contracts/${contractId}/papers`,
          { kind: v.kind, expiresOn: v.expiresOn },
          key,
        );
        close();
        toast(A.paperDone);
        onDone();
      },
    }),
  );
}

export async function swapDialog(d: ContractDetail, onDone: Done): Promise<void> {
  const bikes = await api.get<
    {
      id: number;
      modelId: number;
      model: string;
      plate: string | null;
      onContract: string | null;
    }[]
  >('/api/bikes');
  const free = bikes.filter((b) => b.model === d.contract.modelName && !b.onContract);
  formDialog(A.swap, A.swapHint, (close) =>
    buildForm({
      name: 'Swap the bike',
      submitLabel: S.common.save,
      cancel: { label: S.common.cancel, onclick: close },
      fields: [
        {
          name: 'bikeId',
          label: A.swapBike,
          kind: 'select',
          required: true,
          options: [
            { value: '', label: S.newContract.choose },
            ...free.map((b) => ({
              value: String(b.id),
              label: `${b.model} (${b.plate ?? 'plate not yet registered'})`,
            })),
          ],
          validate: (v) => (v === '' ? S.errors.required : null),
        },
        {
          name: 'reason',
          label: S.contract.reason,
          kind: 'textarea',
          required: true,
          maxlength: 300,
        },
      ],
      onSubmit: async (v, key) => {
        await api.post(
          `/api/contracts/${d.contract.id}/swap-bike`,
          { bikeId: Number(v.bikeId), reason: v.reason },
          key,
        );
        close();
        toast(A.swapDone);
        onDone();
      },
    }),
  );
}

export function cancelDialog(d: ContractDetail, onDone: Done): void {
  formDialog(A.cancel, A.cancelHint, (close) =>
    buildForm({
      name: 'Cancel the contract',
      submitLabel: A.cancel,
      cancel: { label: S.common.cancel, onclick: close },
      fields: [
        {
          name: 'reason',
          label: S.contract.reason,
          kind: 'textarea',
          required: true,
          maxlength: 300,
        },
      ],
      onSubmit: async (v, key) => {
        await api.post(`/api/contracts/${d.contract.id}/cancel`, { reason: v.reason }, key);
        close();
        toast(A.cancelDone);
        onDone();
      },
    }),
  );
}

export function waiveDialog(feeId: number, onDone: Done): void {
  formDialog(S.contract.waiveTitle, S.contract.waiveBody, (close) =>
    buildForm({
      name: 'Waive a late fee',
      submitLabel: S.contract.waive,
      cancel: { label: S.common.cancel, onclick: close },
      fields: [
        {
          name: 'reason',
          label: S.contract.reason,
          kind: 'textarea',
          required: true,
          maxlength: 200,
        },
      ],
      onSubmit: async (v, key) => {
        await api.post(`/api/fees/${feeId}/waive`, { reason: v.reason }, key);
        close();
        toast('Waived.');
        onDone();
      },
    }),
  );
}

export function openCaseDialog(d: ContractDetail, onDone: Done): void {
  formDialog(A.openCase, A.openCaseHint, (close) =>
    buildForm({
      name: 'Open a default case',
      submitLabel: A.openCase,
      cancel: { label: S.common.cancel, onclick: close },
      fields: [
        {
          name: 'note',
          label: S.common.note,
          hint: S.common.noteHint,
          kind: 'textarea',
          required: true,
          maxlength: 300,
        },
      ],
      onSubmit: async (v, key) => {
        await api.post(`/api/contracts/${d.contract.id}/cases`, { note: v.note }, key);
        close();
        toast(A.caseOpened);
        announce(A.caseOpened);
        onDone();
      },
    }),
  );
}
