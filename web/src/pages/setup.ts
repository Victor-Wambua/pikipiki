import { DEFAULT_REMINDER, REMINDER_KINDS, REMINDER_LABEL } from '../../../shared/reminders.ts';
import { parseKes } from '../../../shared/money.ts';
import { api } from '../lib/api.ts';
import { toast } from '../lib/announce.ts';
import {
  button,
  buildForm,
  dataTable,
  money,
  openDialog,
  pageHead,
  sectionTitle,
  status,
} from '../lib/components.ts';
import { h } from '../lib/dom.ts';
import type { RenderResult } from '../lib/router.ts';
import { S } from '../strings.ts';

const T = S.setup;
const refresh = () => window.dispatchEvent(new HashChangeEvent('hashchange'));

interface Model {
  id: number;
  name: string;
  cashPriceKes: number;
  active: boolean;
}
interface Template {
  id: number;
  name: string;
  depositPercent: number;
  financeChargePercent: number;
  payments: number;
  cadence: 'daily' | 'weekly';
  restWeekday: number | null;
  graceDays: number;
  lateFeeFlatKes: number;
  lateFeeCapMonthKes: number;
  lateFeeCapTotalKes: number;
  offDaysPerMonth: number;
  active: boolean;
}
interface Bike {
  id: number;
  model: string;
  plate: string | null;
  onContract: string | null;
  cashPriceKes: number;
}
interface Rider {
  id: number;
  name: string;
  phoneMasked: string;
}

const yesNo = [
  { value: 'true', label: S.common.yes },
  { value: 'false', label: S.common.no },
];

export async function setupPage(): Promise<RenderResult> {
  const [fin, models, templates, riders, bikes] = await Promise.all([
    api.get<{ name: string; place: string } | null>('/api/financier'),
    api.get<Model[]>('/api/models'),
    api.get<Template[]>('/api/templates'),
    api.get<Rider[]>('/api/riders'),
    api.get<Bike[]>('/api/bikes'),
  ]);

  const finForm = buildForm({
    name: T.financier,
    submitLabel: S.common.save,
    fields: [
      {
        name: 'name',
        label: T.financierName,
        required: true,
        value: fin?.name ?? '',
        maxlength: 80,
      },
      { name: 'place', label: T.financierPlace, value: fin?.place ?? '', maxlength: 80 },
    ],
    onSubmit: async (v) => {
      await api.put('/api/financier', { name: v.name, place: v.place });
      toast(T.saved);
    },
  });

  const modelDialog = (m: Model | null) =>
    openDialog(m ? T.editModel : T.addModel, (close) => [
      buildForm({
        name: T.models,
        submitLabel: S.common.save,
        cancel: { label: S.common.cancel, onclick: close },
        fields: [
          { name: 'name', label: T.modelName, required: true, value: m?.name ?? '', maxlength: 80 },
          {
            name: 'cashPriceKes',
            label: T.modelPrice,
            kind: 'kes',
            required: true,
            min: 1,
            value: m?.cashPriceKes ?? '',
          },
          {
            name: 'active',
            label: T.active,
            kind: 'select',
            options: yesNo,
            value: String(m?.active ?? true),
          },
        ],
        onSubmit: async (v, key) => {
          const body = {
            name: v.name,
            cashPriceKes: parseKes(v.cashPriceKes as string),
            active: v.active === 'true',
          };
          if (m) await api.put(`/api/models/${m.id}`, body);
          else await api.post('/api/models', body, key);
          close();
          toast(T.saved);
          refresh();
        },
      }).el,
    ]);

  const templateDialog = (t: Template | null) =>
    openDialog(t ? T.templates : T.addTemplate, (close) => {
      const f = buildForm({
        name: T.templates,
        submitLabel: S.common.save,
        cancel: { label: S.common.cancel, onclick: close },
        fields: [
          {
            name: 'name',
            label: T.templateName,
            required: true,
            value: t?.name ?? '',
            maxlength: 60,
          },
          {
            name: 'depositPercent',
            label: T.deposit,
            kind: 'int',
            required: true,
            min: 5,
            max: 60,
            value: t?.depositPercent ?? 15,
          },
          {
            name: 'financeChargePercent',
            label: T.charge,
            hint: T.chargeHint,
            kind: 'int',
            required: true,
            min: 0,
            max: 40,
            value: t?.financeChargePercent ?? 20,
          },
          {
            name: 'payments',
            label: T.payments,
            kind: 'int',
            required: true,
            min: 4,
            max: 730,
            value: t?.payments ?? 300,
          },
          {
            name: 'cadence',
            label: T.cadence,
            kind: 'select',
            required: true,
            options: [
              { value: 'daily', label: T.cadences.daily },
              { value: 'weekly', label: T.cadences.weekly },
            ],
            value: t?.cadence ?? 'daily',
          },
          {
            name: 'restWeekday',
            label: T.rest,
            kind: 'select',
            options: [
              { value: '', label: T.restNone },
              ...T.weekdays.map((d, i) => ({ value: String(i), label: d })),
            ],
            value:
              t?.restWeekday === null || t?.restWeekday === undefined ? '6' : String(t.restWeekday),
          },
          {
            name: 'graceDays',
            label: T.grace,
            kind: 'int',
            required: true,
            min: 0,
            max: 7,
            value: t?.graceDays ?? 1,
          },
          {
            name: 'lateFeeFlatKes',
            label: T.flat,
            kind: 'kes',
            required: true,
            min: 0,
            value: t?.lateFeeFlatKes ?? 0,
          },
          {
            name: 'lateFeeCapMonthKes',
            label: T.capMonth,
            kind: 'kes',
            required: true,
            min: 0,
            value: t?.lateFeeCapMonthKes ?? 0,
          },
          {
            name: 'lateFeeCapTotalKes',
            label: T.capTotal,
            hint: T.guardrail,
            kind: 'kes',
            required: true,
            min: 0,
            value: t?.lateFeeCapTotalKes ?? 0,
          },
          {
            name: 'offDaysPerMonth',
            label: T.offDays,
            kind: 'int',
            required: true,
            min: 0,
            max: 20,
            value: t?.offDaysPerMonth ?? 4,
          },
          {
            name: 'active',
            label: T.active,
            kind: 'select',
            options: yesNo,
            value: String(t?.active ?? true),
          },
        ],
        onSubmit: async (v, key) => {
          const body = {
            name: v.name,
            depositPercent: Number(v.depositPercent),
            financeChargePercent: Number(v.financeChargePercent),
            payments: Number(v.payments),
            cadence: v.cadence,
            restWeekday:
              v.cadence === 'daily' && v.restWeekday !== '' ? Number(v.restWeekday) : null,
            graceDays: Number(v.graceDays),
            lateFeeFlatKes: parseKes(v.lateFeeFlatKes as string) ?? 0,
            lateFeeCapMonthKes: parseKes(v.lateFeeCapMonthKes as string) ?? 0,
            lateFeeCapTotalKes: parseKes(v.lateFeeCapTotalKes as string) ?? 0,
            offDaysPerMonth: Number(v.offDaysPerMonth),
            active: v.active === 'true',
          };
          if (t) await api.put(`/api/templates/${t.id}`, body);
          else await api.post('/api/templates', body, key);
          close();
          toast(T.saved);
          refresh();
        },
      });
      return [f.el];
    });

  const reminderForms = REMINDER_KINDS.map((k) =>
    buildForm({
      name: REMINDER_LABEL[k],
      submitLabel: S.common.save,
      fields: [
        {
          name: 'text',
          label: REMINDER_LABEL[k],
          kind: 'textarea',
          required: true,
          value: DEFAULT_REMINDER[k],
          maxlength: 320,
        },
      ],
      onSubmit: async (v) => {
        await api.put(`/api/reminders/${k}`, { text: v.text });
        toast(T.saved);
      },
    }),
  );

  return {
    title: T.title,
    node: h(
      'div',
      { class: 'stack' },
      pageHead(T.title, T.lead),
      h('section', { class: 'stack-s narrow' }, h('h2', null, T.financier), finForm.el),
      h(
        'section',
        { class: 'stack-s' },
        sectionTitle(
          T.models,
          button(T.addModel, { small: true, onclick: () => modelDialog(null) }),
        ),
        dataTable<Model>({
          caption: T.models,
          hideCaption: true,
          rows: models,
          columns: [
            { label: T.modelName, rowHeader: true, cell: (m) => m.name },
            { label: T.modelPrice, num: true, cell: (m) => money(m.cashPriceKes) },
            {
              label: T.active,
              cell: (m) => status(m.active ? 'ok' : 'info', m.active ? S.common.yes : S.common.no),
            },
            {
              label: '',
              cardLabel: 'Action',
              cell: (m) => button(T.editModel, { small: true, onclick: () => modelDialog(m) }),
            },
          ],
        }),
      ),
      h(
        'section',
        { class: 'stack-s' },
        sectionTitle(
          T.templates,
          button(T.addTemplate, { small: true, onclick: () => templateDialog(null) }),
        ),
        dataTable<Template>({
          caption: T.templates,
          hideCaption: true,
          wide: true,
          rows: templates,
          columns: [
            { label: T.templateName, rowHeader: true, cell: (t) => t.name },
            { label: 'Deposit', num: true, cell: (t) => `${t.depositPercent}%` },
            { label: 'Charge', num: true, cell: (t) => `${t.financeChargePercent}%` },
            { label: 'Payments', num: true, cell: (t) => String(t.payments) },
            { label: 'Late fee', num: true, cell: (t) => money(t.lateFeeFlatKes) },
            { label: 'Off-days', num: true, cell: (t) => String(t.offDaysPerMonth) },
            {
              label: '',
              cardLabel: 'Action',
              cell: (t) =>
                button(S.common.save.replace('Save', 'Change'), {
                  small: true,
                  onclick: () => templateDialog(t),
                }),
            },
          ],
        }),
      ),
      h(
        'section',
        { class: 'stack-s' },
        h('h2', null, T.riders),
        dataTable<Rider>({
          caption: T.riders,
          hideCaption: true,
          compact: true,
          rows: riders,
          columns: [
            { label: S.list.rider, rowHeader: true, cell: (r) => r.name },
            { label: T.phone, cell: (r) => r.phoneMasked },
          ],
        }),
        h(
          'p',
          { class: 'hint' },
          'Add a rider from “New contract”. Phone numbers are stored as a keyed hash and a masked copy.',
        ),
      ),
      h(
        'section',
        { class: 'stack-s' },
        h('h2', null, T.bikes),
        dataTable<Bike>({
          caption: T.bikes,
          hideCaption: true,
          compact: true,
          rows: bikes,
          columns: [
            { label: T.stock, rowHeader: true, cell: (b) => b.model },
            { label: T.plate, cell: (b) => b.plate ?? 'Not yet registered' },
            { label: T.price, num: true, cell: (b) => money(b.cashPriceKes) },
            {
              label: S.common.status,
              cell: (b) => (b.onContract ? `On ${b.onContract}` : S.newContract.free),
            },
          ],
        }),
      ),
      h(
        'section',
        { class: 'stack-s narrow' },
        h('h2', null, T.reminders),
        h('p', { class: 'hint' }, T.remindersHint),
        ...reminderForms.map((f) => f.el),
      ),
    ),
  };
}
