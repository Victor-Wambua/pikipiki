import type { Role } from '../../shared/permissions.ts';
import { formatDate } from '../../shared/time.ts';
import type { Demo } from './demoHandle.ts';
import { S } from './strings.ts';
import { announce, mountLive } from './lib/announce.ts';
import { button, confirmDialog } from './lib/components.ts';
import { h } from './lib/dom.ts';
import { current, signOut } from './lib/session.ts';

interface NavItem {
  href: string;
  label: string;
  match?: (path: string) => boolean;
}

const is =
  (...prefixes: string[]) =>
  (p: string) =>
    prefixes.some((x) => p === x || p.startsWith(`${x}/`));

const PUBLIC_NAV: NavItem[] = [
  { href: '/', label: S.nav.home, match: (p) => p === '/' },
  { href: '/signin', label: S.nav.signIn, match: is('/signin') },
];

const CALLS: NavItem = { href: '/calls', label: S.nav.calls, match: is('/calls') };
const CONTRACTS: NavItem = {
  href: '/contracts',
  label: S.nav.contracts,
  match: (p) => is('/contracts', '/receipt')(p) && p !== '/contracts/new',
};
const NEW: NavItem = {
  href: '/contracts/new',
  label: S.nav.newContract,
  match: is('/contracts/new'),
};
const REQUESTS: NavItem = { href: '/requests', label: S.nav.requests, match: is('/requests') };
const PAPERS: NavItem = { href: '/papers', label: S.nav.papers, match: is('/papers') };
const CASES: NavItem = { href: '/cases', label: S.nav.cases, match: is('/cases') };
const EXC: NavItem = { href: '/exceptions', label: S.nav.exceptions, match: is('/exceptions') };
const MSG: NavItem = { href: '/reminders', label: S.nav.reminders, match: is('/reminders') };
const DASH: NavItem = { href: '/dashboard', label: S.nav.dashboard, match: is('/dashboard') };
const SETUP: NavItem = { href: '/setup', label: S.nav.setup, match: is('/setup') };
const RECORDS: NavItem = { href: '/records', label: S.nav.records, match: is('/records') };

const STAFF_NAV: Record<Role, NavItem[]> = {
  rider: [
    {
      href: '/me',
      label: S.nav.bike,
      match: (p) => p === '/me' || is('/contracts', '/receipt')(p),
    },
  ],
  agent: [CALLS, NEW, CONTRACTS, REQUESTS, PAPERS],
  manager: [DASH, CONTRACTS, REQUESTS, CASES, EXC, PAPERS, SETUP, RECORDS],
  auditor: [DASH, CONTRACTS, CASES, EXC, PAPERS, MSG, RECORDS],
};

export const homeFor = (r: Role): string =>
  r === 'rider' ? '/me' : r === 'agent' ? '/calls' : '/dashboard';

export interface Shell {
  root: HTMLElement;
  outlet: HTMLElement;
  setActive: (path: string) => void;
  /** Redraw the header and navigation for whoever is signed in, or for a visitor. */
  mountNav: (onSignedOut: () => void) => void;
}

export function buildShell(demo: Demo): Shell {
  const root = h('div', { class: 'app' });
  const outlet = h('main', { id: 'main', tabindex: '-1' });
  const nav = h('nav', { class: 'nav no-print', 'aria-label': S.nav.label });
  const who = h('div', { class: 'who' });
  const frame = h('div', { class: 'frame' }, nav, outlet);

  // One line on a phone. Everything else about the demo is behind "Details".
  const detailsPanel = h(
    'div',
    { id: 'demo-details', class: 'demo-details stack-s', hidden: true },
    h('p', null, S.demo.statement),
    h('p', null, `${S.demo.pinIs} `, h('strong', { class: 'mono' }, demo.pin), '.'),
    h('h2', { class: 'demo-h' }, S.demo.tryTitle),
    h('ol', null, ...S.demo.steps.map((s) => h('li', null, s))),
    h(
      'div',
      { class: 'cluster' },
      button(S.demo.reset, {
        small: true,
        onclick: () =>
          confirmDialog(
            S.demo.resetConfirmTitle,
            [h('p', null, S.demo.resetConfirmBody)],
            S.demo.reset,
            () => demo.reset(),
            true,
          ),
      }),
      h('a', { href: 'https://github.com/Victor-Wambua/pikipiki' }, S.footer.source),
    ),
  );
  const toggle = h(
    'button',
    {
      type: 'button',
      class: 'btn btn--small',
      'aria-expanded': 'false',
      'aria-controls': 'demo-details',
      onclick: () => {
        const open = toggle.getAttribute('aria-expanded') !== 'true';
        toggle.setAttribute('aria-expanded', String(open));
        detailsPanel.hidden = !open;
      },
    },
    S.demo.details,
  );
  const demoBar = h(
    'aside',
    { class: 'demo-bar no-print', 'aria-label': S.demo.detailsLabel },
    h(
      'div',
      { class: 'demo-line' },
      h('p', null, h('strong', null, 'Demo. '), S.demo.short),
      toggle,
    ),
    detailsPanel,
  );
  const clockNote = h('p', { class: 'clock-note no-print', hidden: true });

  const top = h(
    'header',
    { class: 'top' },
    h('a', { class: 'wordmark', href: '#/' }, 'Piki', h('span', null, 'piki')),
    who,
  );
  const foot = h(
    'footer',
    { class: 'foot' },
    h('p', null, S.footer.line),
    h('p', null, S.footer.privacy),
    h('p', { class: 'no-print' }, h('span', { id: 'persist-note' }, '')),
  );

  root.append(
    h(
      'a',
      {
        class: 'skip',
        href: '#main',
        onclick: (e: Event) => {
          e.preventDefault();
          outlet.focus();
        },
      },
      'Skip to content',
    ),
    demoBar,
    top,
    clockNote,
    frame,
    foot,
  );
  mountLive(root);

  const note = foot.querySelector('#persist-note') as HTMLElement;
  setInterval(() => {
    note.textContent = demo.persistence() === 'memory' ? S.demo.notSaved : '';
  }, 4000);

  // The phone navigation bar can grow (large text wraps its items), so the page keeps clear of it by its real height.
  if (typeof ResizeObserver !== 'undefined') {
    // Applied on the next frame: changing layout inside the observer's own callback makes WebKit report a resize loop.
    new ResizeObserver(() =>
      requestAnimationFrame(() => {
        const fixed = getComputedStyle(nav).position === 'fixed';
        document.documentElement.style.setProperty(
          '--nav-h',
          fixed ? `${nav.offsetHeight}px` : '0px',
        );
      }),
    ).observe(nav);
  }

  const items = (): NavItem[] => {
    const me = current();
    return me ? STAFF_NAV[me.user.role] : PUBLIC_NAV;
  };

  function mountNav(onSignedOut: () => void): void {
    const me = current();
    who.replaceChildren(
      ...(me
        ? [
            h('span', null, h('strong', null, me.user.name), ' · ', S.roles[me.user.role]),
            button(S.top.signOut, {
              small: true,
              onclick: async () => {
                await signOut();
                announce('Signed out.');
                onSignedOut();
              },
            }),
          ]
        : [h('span', { class: 'who-tag' }, S.tagline)]),
    );
    // The demo clock is labelled on every screen while it is ahead of the real date.
    if (me && me.demoOffsetDays > 0) {
      clockNote.hidden = false;
      clockNote.textContent = `${S.top.demoDate}: ${formatDate(me.today)} (${me.demoOffsetDays} days ahead of the real date). The clock is for the demo only.`;
    } else clockNote.hidden = true;
    const list = h('ul', null);
    for (const i of items())
      list.append(h('li', null, h('a', { href: `#${i.href}`, 'data-path': i.href }, i.label)));
    nav.replaceChildren(list);
  }

  function setActive(path: string): void {
    for (const a of nav.querySelectorAll('a')) {
      const href = a.getAttribute('data-path') ?? '';
      const item = items().find((i) => i.href === href);
      if (item?.match?.(path)) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
  }

  return { root, outlet, setActive, mountNav };
}
