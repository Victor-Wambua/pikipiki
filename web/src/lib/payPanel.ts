import type { PayRequestView } from '../../../server/domain/payRequests.ts';
import { SCENARIOS } from '../../../server/gateway/simulator.ts';
import {
  MOCK_GATEWAY_CAP_KES,
  PROVIDER_LABEL,
  SANDBOX_CHARGE_KES,
  type ProviderId,
} from '../../../shared/gateway.ts';
import { parseKes } from '../../../shared/money.ts';
import { api, ApiError, keyFor } from './api.ts';
import { announce } from './announce.ts';
import { button, notice } from './components.ts';
import { append, h, nextId, replace } from './dom.ts';
import { formatKes } from './format.ts';
import { S } from '../strings.ts';

const P = S.pay;
/** About 1.5 s at first, then easing off. The last value repeats. */
const BACKOFF_MS = [1_500, 1_500, 2_000, 3_000, 4_000, 5_000];
const LATE_WATCH_MS = 45_000;

export interface PayContext {
  contractId: number;
  /** What is still owed on the contract, late fees included. */
  owedKes: number;
  /** Late fees and everything due on or before today. */
  upToDateKes: number;
  /** What the next payment asks for. */
  nextKes: number;
  /** Shown as a hint in the demo only. */
  demoPhoneHint?: string;
  /** Called once when the payment is recorded, so the screen behind can show the new balance. */
  onPaid: () => void | Promise<void>;
}

interface WhatIf {
  creditKes: number;
  outstandingAfterKes: number;
  daysToOwnAfter: number;
  toBikeKes: number;
  toChargeKes: number;
  toLateFeesKes: number;
}

/** The pay-by-prompt panel: form, then a progress panel that polls until the gateway has decided. */
export async function payPanel(c: PayContext): Promise<HTMLElement> {
  const [options, existing] = await Promise.all([
    api.get<{ providers: ProviderId[]; allowScenarios: boolean }>('/api/pay/options'),
    api.get<PayRequestView[]>(`/api/pay/requests?contractId=${c.contractId}`),
  ]);
  const stage = h('div', { class: 'stack' });
  const keys = new Map<string, string>();
  const root = h('section', { class: 'stack pay-panel', 'aria-labelledby': 'pay-h' });
  const initial = Math.min(c.nextKes > 0 ? c.nextKes : c.owedKes, c.owedKes);

  // ---- progress ---------------------------------------------------------------------------------
  function showProgress(first: PayRequestView): void {
    let view = first;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let paidSignalled = false;
    const panel = h('div', {
      class: 'progress',
      role: 'group',
      'aria-label': 'Payment progress',
      tabindex: '-1',
    });
    const draw = (changed: boolean): void => {
      const done = view.status === 'succeeded';
      const bad =
        view.status === 'failed' || view.status === 'cancelled' || view.status === 'timed_out';
      const review = view.status === 'needs_review';
      const title = done
        ? P.paid
        : review
          ? P.needsPerson
          : bad
            ? P.failed
            : view.status === 'creating'
              ? P.sending
              : P.confirming;
      const waiting = !done && !bad && !review;
      replace(
        panel,
        h(
          'h3',
          null,
          waiting ? h('span', { class: 'pulse', 'aria-hidden': 'true' }) : null,
          waiting ? ' ' : '',
          title,
        ),
        h(
          'p',
          null,
          done && view.receiptNo
            ? P.paidLine(formatKes(view.chargedKes), view.receiptNo)
            : view.message,
        ),
        h(
          'p',
          { class: 'hint' },
          `${P.reference}: ${view.id} · ${PROVIDER_LABEL[view.provider]} · ${formatKes(view.chargedKes)}${view.phoneMasked ? ` · ${view.phoneMasked}` : ''}`,
        ),
        done && view.paymentId
          ? h(
              'div',
              { class: 'cluster' },
              h(
                'a',
                { class: 'btn btn--primary', href: `#/receipt/${view.paymentId}` },
                P.viewReceipt,
              ),
            )
          : null,
        bad
          ? h(
              'div',
              { class: 'cluster' },
              button(P.tryAgain, { kind: 'primary', onclick: () => renderForm() }),
            )
          : null,
        review ? h('p', { class: 'hint' }, P.keepRef) : null,
      );
      announce(title);
      if (changed) panel.scrollIntoView({ block: 'nearest' });
      if (done && !view.isTest && !paidSignalled) {
        paidSignalled = true;
        panel.focus({ preventScroll: true });
        void c.onPaid();
      }
    };
    const settled = () =>
      ['succeeded', 'failed', 'cancelled', 'timed_out', 'needs_review', 'creating'].includes(
        view.status,
      );
    const tick = async (): Promise<void> => {
      if (!document.contains(panel)) return;
      if (document.hidden) {
        document.addEventListener('visibilitychange', () => void tick(), { once: true });
        return;
      }
      try {
        const next = await api.get<PayRequestView>(`/api/pay/requests/${view.id}`);
        const changed = next.status !== view.status;
        view = next;
        if (changed) draw(true);
      } catch (e) {
        const wait = e instanceof ApiError ? (e.retryAfterSeconds ?? 0) : 0;
        if (wait > 0) await new Promise((r) => setTimeout(r, wait * 1000));
      }
      // A timed-out prompt is watched a little longer: a late success moves it to "needs a person", never to paid.
      if (view.status === 'timed_out' && Date.now() > view.expiresAt + LATE_WATCH_MS) return;
      if (view.status !== 'timed_out' && settled()) return;
      attempt += 1;
      timer = setTimeout(() => void tick(), BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]);
    };
    replace(stage, panel);
    draw(false);
    if (!settled() || view.status === 'timed_out') timer = setTimeout(() => void tick(), 1_200);
    window.addEventListener('hashchange', () => timer && clearTimeout(timer), { once: true });
  }

  // ---- form -------------------------------------------------------------------------------------
  const ids = {
    amount: nextId('amt'),
    phone: nextId('ph'),
    scn: nextId('scn'),
    ack: nextId('ack'),
  };
  const amountInput = h('input', {
    id: ids.amount,
    name: 'amount',
    type: 'text',
    inputmode: 'numeric',
    autocomplete: 'off',
    enterkeyhint: 'next',
    value: String(initial),
    'aria-describedby': `${ids.amount}-hint ${ids.amount}-what ${ids.amount}-err`,
  });
  const phoneInput = h('input', {
    id: ids.phone,
    name: 'phone',
    type: 'tel',
    inputmode: 'tel',
    autocomplete: 'off',
    enterkeyhint: 'go',
    'aria-describedby': `${ids.phone}-hint ${ids.phone}-err`,
  });
  const amountErr = h('p', { id: `${ids.amount}-err`, class: 'field-error', hidden: true });
  const phoneErr = h('p', { id: `${ids.phone}-err`, class: 'field-error', hidden: true });
  const ackErr = h('p', { class: 'field-error', hidden: true, id: `${ids.ack}-err` });
  const summary = h('div', { 'aria-live': 'assertive' });
  const what = h('p', { id: `${ids.amount}-what`, class: 'what-if', 'aria-live': 'polite' });
  let provider: ProviderId = 'simulator';
  const ack = h('input', { id: ids.ack, type: 'checkbox', 'aria-describedby': `${ids.ack}-err` });
  const ackBox = h(
    'div',
    { class: 'stack-s', hidden: true },
    notice(
      'warn',
      'Before you use the sandbox',
      'This sends a real prompt to a real phone. Use only your own number.',
    ),
    h('div', { class: 'check' }, ack, h('label', { for: ids.ack }, P.sandboxAck)),
    ackErr,
  );
  const scenario = h(
    'select',
    { id: ids.scn },
    ...SCENARIOS.map((s) => h('option', { value: s }, P.scenarios[s] ?? s)),
  );
  const scenarioBox = h(
    'div',
    { class: 'field', hidden: !options.allowScenarios },
    h('label', { for: ids.scn }, P.outcome),
    h('p', { class: 'hint' }, 'Demo only: choose how the simulated rider answers.'),
    scenario,
  );
  const sandboxNote = h('p', { class: 'hint', hidden: true });

  const setErr = (el: HTMLElement, input: HTMLElement | null, msg: string | null) => {
    el.textContent = msg ?? '';
    el.hidden = msg === null;
    if (input) {
      if (msg) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
  };

  let whatTimer: ReturnType<typeof setTimeout> | undefined;
  const showWhatIf = (): void => {
    clearTimeout(whatTimer);
    const amount = parseKes(amountInput.value);
    if (amount === null || amount < 1 || amount > c.owedKes) {
      what.textContent = '';
      return;
    }
    whatTimer = setTimeout(async () => {
      try {
        const w = await api.get<WhatIf>(`/api/contracts/${c.contractId}/what-if?amount=${amount}`);
        if (parseKes(amountInput.value) !== amount) return;
        what.textContent =
          w.creditKes > 0
            ? P.afterCredit(formatKes(w.creditKes))
            : w.outstandingAfterKes === 0
              ? P.afterOwned(formatKes(0))
              : `${P.after(w.daysToOwnAfter, formatKes(w.outstandingAfterKes))} ${P.split(formatKes(w.toBikeKes), formatKes(w.toChargeKes), formatKes(w.toLateFeesKes))}`;
      } catch {
        what.textContent = '';
      }
    }, 250);
  };
  amountInput.addEventListener('input', showWhatIf);

  const syncProvider = () => {
    ackBox.hidden = provider !== 'sandbox';
    scenarioBox.hidden = !options.allowScenarios || provider === 'sandbox';
    sandboxNote.hidden = provider !== 'sandbox';
    sandboxNote.textContent =
      provider === 'sandbox'
        ? `This will charge a flat ${formatKes(SANDBOX_CHARGE_KES)} test, whatever the amount above. It is kept out of the balance.`
        : '';
  };
  const hintFor: Record<ProviderId, [string, string]> = {
    simulator: [P.simulator, P.simulatorHint],
    gateway: [P.gateway, P.gatewayHint],
    sandbox: [P.sandbox, P.sandboxHint],
  };
  const providerCards = h(
    'fieldset',
    null,
    h('legend', null, P.how),
    ...options.providers.map((p) =>
      h(
        'div',
        { class: 'check' },
        h('input', {
          type: 'radio',
          name: 'provider',
          value: p,
          id: `${ids.ack}-prov-${p}`,
          checked: p === 'simulator',
          onchange: () => {
            provider = p;
            syncProvider();
          },
        }),
        h(
          'label',
          { for: `${ids.ack}-prov-${p}` },
          h('strong', null, hintFor[p][0]),
          h('br'),
          h('span', { class: 'muted' }, hintFor[p][1]),
        ),
      ),
    ),
  );

  const submit = button(P.send, { kind: 'primary', type: 'submit', block: true });
  const quick: HTMLElement[] = [];
  const setAmount = (n: number) => {
    amountInput.value = String(n);
    showWhatIf();
  };
  if (c.nextKes > 0)
    quick.push(
      button(P.todays(formatKes(c.nextKes)), { small: true, onclick: () => setAmount(c.nextKes) }),
    );
  if (c.upToDateKes > 0 && c.upToDateKes !== c.nextKes)
    quick.push(
      button(P.upToDate(formatKes(c.upToDateKes)), {
        small: true,
        onclick: () => setAmount(c.upToDateKes),
      }),
    );
  if (c.owedKes !== c.nextKes)
    quick.push(
      button(P.everything(formatKes(c.owedKes)), {
        small: true,
        onclick: () => setAmount(c.owedKes),
      }),
    );

  const form = h(
    'form',
    { class: 'form', novalidate: true, 'aria-label': P.title },
    summary,
    h(
      'div',
      { class: 'field' },
      h('label', { for: ids.amount }, P.amount),
      h(
        'p',
        { class: 'hint', id: `${ids.amount}-hint` },
        P.amountHint(formatKes(c.upToDateKes), formatKes(c.owedKes)),
      ),
      h('div', { class: 'input-prefix' }, h('span', { 'aria-hidden': 'true' }, 'KES'), amountInput),
      amountErr,
      quick.length ? h('div', { class: 'cluster no-print' }, ...quick) : null,
      what,
    ),
    h(
      'div',
      { class: 'field' },
      h('label', { for: ids.phone }, P.phone),
      h(
        'p',
        { class: 'hint', id: `${ids.phone}-hint` },
        c.demoPhoneHint ? `${P.phoneHint} ${c.demoPhoneHint}` : P.phoneHint,
      ),
      phoneInput,
      phoneErr,
    ),
    providerCards,
    sandboxNote,
    ackBox,
    scenarioBox,
    submit,
  );

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (submit.disabled) return;
    replace(summary);
    setErr(amountErr, amountInput, null);
    setErr(phoneErr, phoneInput, null);
    ackErr.hidden = true;
    const amount = parseKes(amountInput.value);
    let first: HTMLElement | null = null;
    if (amount === null || amount < 1) {
      setErr(amountErr, amountInput, S.errors.wholeShillings);
      first = amountInput;
    } else if (amount > c.owedKes) {
      setErr(amountErr, amountInput, `Enter up to ${formatKes(c.owedKes)}, which is what is owed.`);
      first = amountInput;
    } else if (provider === 'gateway' && amount > MOCK_GATEWAY_CAP_KES) {
      setErr(amountErr, amountInput, P.overCap(formatKes(MOCK_GATEWAY_CAP_KES)));
      first = amountInput;
    }
    if (phoneInput.value.trim() === '') {
      setErr(phoneErr, phoneInput, S.errors.phone);
      first ??= phoneInput;
    }
    if (provider === 'sandbox' && !ack.checked) {
      ackErr.textContent = S.errors.tick;
      ackErr.hidden = false;
      first ??= ack;
    }
    if (first || amount === null) {
      replace(summary, notice('bad', S.errors.fixCount(1)));
      first?.focus();
      return;
    }
    submit.disabled = true;
    submit.textContent = P.sending;
    try {
      const body = {
        contractId: c.contractId,
        amountKes: amount,
        phone: phoneInput.value,
        provider,
        ...(options.allowScenarios && provider !== 'sandbox' ? { scenario: scenario.value } : {}),
        sandboxAcknowledged: provider === 'sandbox' && ack.checked,
      };
      // One key per distinct request: a double tap or a retry after a lost answer cannot create a second payment.
      const view = await api.post<PayRequestView>(
        '/api/pay/requests',
        body,
        keyFor(keys, 'pay', { ...body, phone: '' }),
      );
      form.hidden = true;
      showProgress(view);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (err instanceof ApiError && err.field === 'phone') {
        setErr(phoneErr, phoneInput, msg);
        phoneInput.focus();
      } else if (err instanceof ApiError && err.field === 'amount') {
        setErr(amountErr, amountInput, msg);
        amountInput.focus();
      } else {
        const n = notice('bad', P.failed, msg);
        n.setAttribute('tabindex', '-1');
        replace(summary, n);
        n.focus();
      }
      submit.disabled = false;
      submit.textContent = P.send;
    }
  });

  function renderForm(): void {
    replace(stage);
    form.hidden = false;
    submit.disabled = false;
    submit.textContent = P.send;
    stage.after(form);
    showWhatIf();
  }

  const resumable = existing.find((r) => r.status === 'pending' || r.status === 'creating');
  append(root, [
    h('h2', { id: 'pay-h' }, P.title),
    h('p', { class: 'muted' }, P.lead),
    !navigator.onLine ? notice('warn', null, P.offline) : null,
    resumable ? notice('info', null, P.resumed) : null,
    stage,
  ]);
  if (resumable) showProgress(resumable);
  root.append(form);
  form.hidden = !!resumable;
  showWhatIf();
  return root;
}
