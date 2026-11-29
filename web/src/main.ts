import './styles/tokens.css';
import './styles/base.css';
import './styles/app.css';
import './styles/print.css';
import { DEMO_PIN } from '../../shared/demo.ts';
import type { Permission } from '../../shared/permissions.ts';
import type { Demo } from './demoHandle.ts';
import { buildShell, homeFor } from './shell.ts';
import { signInPage } from './pages/signin.ts';
import { homePage } from './pages/home.ts';
import { contractPage } from './pages/contract.ts';
import { newContractPage } from './pages/newContract.ts';
import { callsPage, contractsPage } from './pages/lists.ts';
import { requestsPage } from './pages/requests.ts';
import { casesPage, exceptionsPage, noticePage, papersPage, remindersPage } from './pages/work.ts';
import { dashboardPage } from './pages/dashboard.ts';
import { receiptPage, statementPage, transferPage } from './pages/receipts.ts';
import { setupPage } from './pages/setup.ts';
import { recordsPage } from './pages/records.ts';
import { ApiError, onSessionEnd } from './lib/api.ts';
import { h } from './lib/dom.ts';
import { route, start, type RenderResult } from './lib/router.ts';
import { allowed, clearLocal, current, restore } from './lib/session.ts';
import { api } from './lib/api.ts';
import { showUpdateBanner, watchForUpdate } from './lib/swUpdate.ts';
import { S } from './strings.ts';
import { notice } from './lib/components.ts';
import { announce, clearToasts } from './lib/announce.ts';

const boot = document.getElementById('boot');
const mount = document.getElementById('app') as HTMLElement;

const SESSION_KEY = 'pikipiki-demo:session';
const hadSession = (): boolean => {
  try {
    return sessionStorage.getItem(SESSION_KEY) !== null;
  } catch {
    return false;
  }
};

/** The pages anyone can open, with no sign-in. Everything else needs a session, and the server checks it again. */
const PUBLIC = ['/', '/signin'];
const isPublic = (path: string): boolean => PUBLIC.some((p) => path === p);

async function main(): Promise<void> {
  // The database engine (SQLite as WebAssembly, the server code and the sample data) is a separate chunk. The landing
  // page paints without it; it is fetched the first time a screen needs data.
  let loading: Promise<Demo> | null = null;
  let real: Demo | null = null;
  const ensure = (): Promise<Demo> => {
    loading ??= import('./runtime/runtime.ts').then((m) => m.startDemo()).then((d) => (real = d));
    return loading;
  };
  const demo: Demo = {
    persistence: () => real?.persistence() ?? 'saved',
    pin: DEMO_PIN,
    reset: async () => (await ensure()).reset(),
  };
  let signedOutReason: 'locked' | 'signed_out' | null = null;
  const shell = buildShell(demo);
  mount.replaceChildren(shell.root);
  shell.mountNav(() => toVisitor());
  boot?.remove();

  function toVisitor(): void {
    clearToasts();
    clearLocal();
    shell.mountNav(() => toVisitor());
    location.hash = '#/';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  }

  document.addEventListener('pikipiki:session-changed', () => shell.mountNav(() => toVisitor()));

  onSessionEnd((reason) => {
    // Several requests can fail together when a session ends. The first one names the reason; the rest are ignored.
    if (!current()) return;
    signedOutReason = reason;
    clearToasts();
    clearLocal();
    shell.mountNav(() => toVisitor());
    location.hash = '#/signin';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    announce(reason === 'locked' ? S.signin.locked : S.signin.signedOut);
  });

  const wrap =
    (
      fn: (
        q: URLSearchParams,
        p: Record<string, string>,
      ) => Promise<RenderResult | HTMLElement> | RenderResult | HTMLElement,
      title: string,
      needsData = true,
    ) =>
    async (c: {
      query: URLSearchParams;
      params: Record<string, string>;
    }): Promise<RenderResult | null> => {
      try {
        if (needsData) await ensure();
        const out = await fn(c.query, c.params);
        return out instanceof HTMLElement ? { title, node: out } : out;
      } catch (e) {
        // The session ended while loading: the sign-in page is showing, so leave it alone.
        if (e instanceof ApiError && e.status === 401) return null;
        return {
          title: S.errors.loadFailed,
          node: h(
            'div',
            { class: 'stack' },
            h('h1', { id: 'page-title', tabindex: '-1' }, S.errors.loadFailed),
            notice('bad', null, e instanceof Error ? e.message : S.errors.loadFailedHint),
            h(
              'button',
              { class: 'btn', type: 'button', onclick: () => location.reload() },
              S.common.retry,
            ),
          ),
        };
      }
    };

  const denied = (): RenderResult => ({
    title: 'Not allowed',
    node: h(
      'div',
      { class: 'stack' },
      h('h1', { id: 'page-title', tabindex: '-1' }, S.errors.forbidden),
      h('a', { href: '#/' }, 'Go to the start'),
    ),
  });
  const needs = (
    p: Permission,
    title: string,
    fn: (
      q: URLSearchParams,
      params: Record<string, string>,
    ) => Promise<RenderResult> | RenderResult,
  ) => wrap(async (q, params) => (allowed(p) ? await fn(q, params) : denied()), title);

  route(
    '/',
    wrap(() => homePage(), S.home.title, false),
  );
  route(
    '/signin',
    wrap(
      () => signInPage(demo, () => void begin(), signedOutReason, ensure),
      S.signin.title,
      false,
    ),
  );
  route(
    '/me',
    needs('rider.self', S.nav.bike, async () => {
      const mine = await api.get<{ id: number }[]>('/api/me/contracts');
      if (mine.length === 0)
        return {
          title: S.nav.bike,
          node: h(
            'div',
            { class: 'stack' },
            h('h1', { id: 'page-title', tabindex: '-1' }, S.nav.bike),
            h('p', null, 'You have no contract yet. Your agent makes one with you at the counter.'),
          ),
        };
      return contractPage((mine[0] as { id: number }).id);
    }),
  );
  route(
    '/calls',
    needs('contract.view', S.calls.title, () => callsPage()),
  );
  route(
    '/contracts/new',
    needs('contract.create', S.newContract.title, () => newContractPage()),
  );
  route(
    '/contracts',
    needs('contract.view', S.list.title, (q) => contractsPage(q)),
  );
  route(
    '/contracts/:id/statement',
    wrap((_q, p) => statementPage(Number(p.id)), S.statementPage.title),
  );
  route(
    '/contracts/:id/transfer',
    wrap((_q, p) => transferPage(Number(p.id)), S.transferPage.title),
  );
  route(
    '/contracts/:id',
    wrap((_q, p) => contractPage(Number(p.id)), S.contract.title),
  );
  route(
    '/receipt/:id',
    wrap((_q, p) => receiptPage(Number(p.id)), S.receipt.title),
  );
  route(
    '/requests',
    needs('contract.view', S.requests.title, () => requestsPage()),
  );
  route(
    '/papers',
    needs('contract.view', S.papers.title, () => papersPage()),
  );
  route(
    '/cases',
    needs('contract.view', S.cases.title, () => casesPage()),
  );
  route(
    '/notice/:contract/:event',
    needs('contract.view', S.cases.notice, (_q, p) =>
      noticePage(Number(p.contract), Number(p.event)),
    ),
  );
  route(
    '/exceptions',
    needs('exception.view', S.exceptions.title, () => exceptionsPage()),
  );
  route(
    '/reminders',
    needs('reminder.view', S.reminders.title, () => remindersPage()),
  );
  route(
    '/dashboard',
    needs('dashboard.view', S.dashboard.title, () => dashboardPage()),
  );
  route(
    '/setup',
    needs('setup.manage', S.setup.title, () => setupPage()),
  );
  route(
    '/records',
    needs('audit.view', S.records.title, () => recordsPage()),
  );

  async function begin(): Promise<void> {
    const me = await restore();
    if (!me) return;
    signedOutReason = null;
    shell.mountNav(() => toVisitor());
    location.hash = `#${homeFor(me.user.role)}`;
  }

  // A returning staff session is restored first (this loads the engine); a visitor's landing page does not.
  if (hadSession()) {
    await ensure();
    await restore();
    shell.mountNav(() => toVisitor());
  }

  start(shell.outlet, {
    guard: (path) => {
      const me = current();
      if (!isPublic(path) && !me) return '/signin';
      if (path === '/signin' && me) return homeFor(me.user.role);
      return null;
    },
    notFound: () => ({
      title: 'Not found',
      node: h(
        'div',
        { class: 'stack' },
        h('h1', { id: 'page-title', tabindex: '-1' }, S.errors.notFound),
        h('a', { href: '#/' }, 'Go to the start'),
      ),
    }),
    after: (path) => {
      shell.setActive(path);
      const heading = document.getElementById('page-title');
      (heading ?? shell.outlet).focus();
      window.scrollTo(0, 0);
    },
  });

  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    // The page may have finished loading while the demo database was starting, so do not wait for a `load` that already happened.
    const register = () =>
      navigator.serviceWorker
        .register(`${import.meta.env.BASE_URL}sw.js`)
        .then((registration) =>
          watchForUpdate(navigator.serviceWorker, registration, () => showUpdateBanner(document)),
        )
        .catch(() => undefined);
    if (document.readyState === 'complete') void register();
    else window.addEventListener('load', () => void register());
  }
}

main().catch((err: unknown) => {
  console.error(err);
  const message = `The demo could not start in this browser (${err instanceof Error ? err.message : 'unknown error'}). It needs a recent browser with WebAssembly. Try a private window if storage is blocked.`;
  mount.replaceChildren(
    h('div', { class: 'boot', role: 'alert' }, h('h1', null, S.app), h('p', null, message)),
  );
  boot?.remove();
});
