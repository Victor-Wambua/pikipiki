import type { Quote } from '../../../server/domain/contracts.ts';
import { DEMO_RIDER_PHONES } from '../../../shared/demo.ts';
import { formatDateLong } from '../../../shared/time.ts';
import { api, ApiError } from '../lib/api.ts';
import { announce } from '../lib/announce.ts';
import { button, buildForm, kv, money, notice, openDialog, pageHead } from '../lib/components.ts';
import { append, h, replace } from '../lib/dom.ts';
import type { RenderResult } from '../lib/router.ts';
import { current } from '../lib/session.ts';
import { S } from '../strings.ts';
import { deskPaymentDialog } from './contractActions.ts';
import type { ContractDetail } from '../../../server/domain/reports.ts';

const N = S.newContract;

interface RiderRow {
  id: number;
  name: string;
  phoneMasked: string;
}
interface BikeRow {
  id: number;
  model: string;
  cashPriceKes: number;
  plate: string | null;
  onContract: string | null;
}
interface TemplateRow {
  id: number;
  name: string;
  active: boolean;
}
interface ModelRow {
  id: number;
  name: string;
  active: boolean;
}

/** Make a contract with the rider present: the numbers, the agreement in plain words, the rider's own phone number, then the deposit. */
export async function newContractPage(): Promise<RenderResult> {
  const me = current();
  const [riders, bikes, templates] = await Promise.all([
    api.get<RiderRow[]>('/api/riders'),
    api.get<BikeRow[]>('/api/bikes'),
    api.get<TemplateRow[]>('/api/templates'),
  ]);
  const free = bikes.filter((b) => !b.onContract);
  const root = h('div', { class: 'stack' });
  const stage = h('div', { class: 'stack', 'aria-live': 'polite' });

  const reloadPage = () => {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  };

  const addRider = () =>
    openDialog(N.newRider, (close) => [
      buildForm({
        name: 'Add a rider',
        submitLabel: S.common.save,
        cancel: { label: S.common.cancel, onclick: close },
        fields: [
          { name: 'name', label: N.riderName, required: true, maxlength: 60, autocomplete: 'off' },
          {
            name: 'phone',
            label: N.riderPhone,
            kind: 'tel',
            required: true,
            autocomplete: 'off',
            maxlength: 20,
          },
        ],
        onSubmit: async (v, key) => {
          await api.post('/api/riders', { name: v.name, phone: v.phone }, key);
          close();
          reloadPage();
        },
      }).el,
    ]);

  const addBike = async () => {
    const models = (await api.get<ModelRow[]>('/api/models')).filter((m) => m.active);
    openDialog(N.newBike, (close) => [
      buildForm({
        name: 'Add a bike',
        submitLabel: S.common.save,
        cancel: { label: S.common.cancel, onclick: close },
        fields: [
          {
            name: 'modelId',
            label: N.bikeModel,
            kind: 'select',
            required: true,
            options: models.map((m) => ({ value: String(m.id), label: m.name })),
          },
          {
            name: 'plate',
            label: N.bikePlate,
            hint: N.bikePlateHint,
            maxlength: 10,
            autocomplete: 'off',
          },
        ],
        onSubmit: async (v, key) => {
          await api.post('/api/bikes', { modelId: Number(v.modelId), plate: v.plate }, key);
          close();
          reloadPage();
        },
      }).el,
    ]);
  };

  const pick = buildForm({
    name: 'Choose rider, bike and template',
    submitLabel: N.show,
    fields: [
      {
        name: 'riderId',
        label: N.rider,
        kind: 'select',
        required: true,
        options: [
          { value: '', label: N.choose },
          ...riders.map((r) => ({ value: String(r.id), label: `${r.name} (${r.phoneMasked})` })),
        ],
        validate: (v) => (v === '' ? S.errors.required : null),
      },
      {
        name: 'bikeId',
        label: N.bike,
        kind: 'select',
        required: true,
        options: [
          { value: '', label: N.choose },
          ...free.map((b) => ({
            value: String(b.id),
            label: `${b.model}, ${b.plate ?? 'plate not yet registered'}`,
          })),
        ],
        validate: (v) => (v === '' ? S.errors.required : null),
      },
      {
        name: 'templateId',
        label: N.template,
        kind: 'select',
        required: true,
        options: [
          { value: '', label: N.choose },
          ...templates.filter((t) => t.active).map((t) => ({ value: String(t.id), label: t.name })),
        ],
        validate: (v) => (v === '' ? S.errors.required : null),
      },
    ],
    onSubmit: async (v) => {
      const body = {
        riderId: Number(v.riderId),
        bikeId: Number(v.bikeId),
        templateId: Number(v.templateId),
      };
      const quote = await api.post<Quote>(
        '/api/contracts/quote',
        body,
        'quote-' + crypto.randomUUID(),
      );
      showQuote(body, quote);
    },
  });

  function showQuote(
    body: { riderId: number; bikeId: number; templateId: number },
    q: Quote,
  ): void {
    const confirm = buildForm({
      name: 'Rider confirms',
      submitLabel: N.agree,
      fields: [
        {
          name: 'confirmPhone',
          label: N.confirmPhone,
          kind: 'tel',
          required: true,
          autocomplete: 'off',
          maxlength: 20,
          enterkeyhint: 'go',
          hint: `${N.confirmHint}${me?.demo && DEMO_RIDER_PHONES[q.riderName] ? ` ${N.confirmDemo(q.riderName, DEMO_RIDER_PHONES[q.riderName] as string)}` : ''}`,
          validate: (v) => (v.replace(/\D/g, '').length >= 9 ? null : S.errors.phone),
        },
      ],
      onSubmit: async (v, key) => {
        try {
          const r = await api.post<{ contractId: number; code: string }>(
            '/api/contracts',
            { ...body, summaryHash: q.summaryHash, confirmPhone: v.confirmPhone },
            key,
          );
          announce(N.created(r.code));
          showCreated(r.contractId, r.code, q);
        } catch (e) {
          if (e instanceof ApiError && e.code === 'terms_changed') {
            replace(stage, notice('warn', null, N.changed));
            pick.el.hidden = false;
            return;
          }
          throw e;
        }
      },
    });
    replace(
      stage,
      h(
        'section',
        { class: 'stack', 'aria-labelledby': 'fig-h' },
        h('h2', { id: 'fig-h' }, N.figures),
        kv([
          [S.contract.cashPrice, money(q.terms.cashPriceKes)],
          [`${S.contract.deposit} (${q.terms.depositPercent}%)`, money(q.depositKes)],
          [S.contract.financeCharge, money(q.financeChargeKes)],
          [S.contract.totalToPay, h('strong', null, money(q.totalKes))],
          [N.regular, money(q.regularPaymentKes)],
          [N.firstDue, formatDateLong(q.firstDueDate)],
          [N.finalDate, formatDateLong(q.finalDate)],
        ]),
      ),
      h(
        'section',
        { class: 'stack-s', 'aria-labelledby': 'agr-h' },
        h('h2', { id: 'agr-h' }, N.agreementTitle),
        h('ol', { class: 'agreement' }, ...q.agreement.lines.map((l) => h('li', null, l))),
      ),
      h(
        'section',
        { class: 'stack-s', 'aria-labelledby': 'conf-h' },
        h('h2', { id: 'conf-h' }, N.confirmTitle),
        confirm.el,
      ),
    );
    pick.el.hidden = true;
    stage.querySelector('h2')?.scrollIntoView({ block: 'start' });
    announce(N.figures);
  }

  function showCreated(contractId: number, code: string, q: Quote): void {
    const next = h(
      'div',
      { class: 'stack' },
      notice('ok', N.created(code)),
      h('h2', null, N.nextDeposit),
      h('p', null, N.nextDepositBody),
      h(
        'div',
        { class: 'cluster' },
        button(S.actions.deskPayment, {
          kind: 'primary',
          onclick: async () => {
            const d = await api.get<ContractDetail>(`/api/contracts/${contractId}`);
            deskPaymentDialog(
              d,
              () => {
                location.hash = `#/contracts/${contractId}`;
              },
              q.depositKes,
            );
          },
        }),
        h('a', { class: 'btn', href: `#/contracts/${contractId}` }, N.openContract),
      ),
    );
    replace(stage, next);
    (next.querySelector('h2') as HTMLElement | null)?.setAttribute('tabindex', '-1');
  }

  append(root, [
    pageHead(
      N.title,
      N.lead,
      button(N.newRider, { small: true, onclick: addRider }),
      button(N.newBike, { small: true, onclick: () => void addBike() }),
    ),
    riders.length === 0 ? notice('warn', null, N.noRiders) : null,
    free.length === 0 ? notice('warn', null, N.noBikes) : null,
    pick.el,
    stage,
  ]);
  return { title: N.title, node: root };
}
