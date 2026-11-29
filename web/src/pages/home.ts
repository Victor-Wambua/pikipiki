import { h } from '../lib/dom.ts';
import { S } from '../strings.ts';

/** The landing page. It needs no database, so it paints before the engine is downloaded. */
export function homePage(): HTMLElement {
  const H = S.home;
  const block = (title: string, body: string) =>
    h('section', { class: 'stack-s' }, h('h2', null, title), h('p', null, body));
  return h(
    'div',
    { class: 'stack home' },
    h(
      'div',
      { class: 'stack' },
      h('h1', { id: 'page-title', tabindex: '-1' }, H.title),
      h('p', { class: 'lead' }, H.lead),
      h(
        'div',
        { class: 'cluster' },
        h('a', { class: 'btn btn--primary', href: '#/signin' }, H.signIn),
        h(
          'button',
          {
            type: 'button',
            class: 'btn',
            onclick: () => {
              // The guided path lives in the demo bar's Details panel, so open it and show it.
              const toggle = document.querySelector<HTMLElement>('[aria-controls="demo-details"]');
              if (toggle?.getAttribute('aria-expanded') !== 'true') toggle?.click();
              window.scrollTo(0, 0);
              toggle?.focus();
            },
          },
          H.seeGuide,
        ),
      ),
    ),
    h(
      'div',
      { class: 'cols' },
      block(H.forRiders, H.ridersBody),
      block(H.forAgents, H.agentsBody),
      block(H.forManagers, H.managersBody),
    ),
    h(
      'section',
      { class: 'notice notice--info' },
      h('strong', null, H.notTitle),
      h('p', null, H.notBody),
    ),
    block(H.how, H.howBody),
  );
}
