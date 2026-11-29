import { test as base, expect, type Page } from '@playwright/test';

/** Hosts the page may never reach in tests: the live M-Pesa gateways. CI never calls a live gateway. */
export const BLOCKED = ['workers.dev'];

export const PIN = '246810';

export const test = base.extend<{ hosts: Set<string>; errors: string[] }>({
  hosts: async ({ page }, use) => {
    const hosts = new Set<string>();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      hosts.add(url.host);
      if (BLOCKED.some((b) => url.host.endsWith(b))) return route.abort('blockedbyclient');
      return route.continue();
    });
    await use(hosts);
  },
  errors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(`console: ${m.text()}`);
    });
    await use(errors);
  },
});

export { expect };

export const HOME = 'Pikipiki: pay for a bike a little at a time';

/**
 * A visit that starts from the seeded demo: browser storage cleared, then a screen that needs data opened, so the
 * database engine (loaded on demand) has started and the sample data is seeded.
 */
export async function freshDemo(page: Page): Promise<void> {
  await page.goto('/#/signin');
  await page.getByLabel('Username').focus();
  await page.waitForFunction(
    () => performance.getEntriesByName('pik:data-ready').length > 0,
    null,
    { timeout: 120_000 },
  );
  await page.evaluate(async () => {
    localStorage.clear();
    sessionStorage.clear();
    await new Promise<void>((resolve) => {
      const r = indexedDB.deleteDatabase('pikipiki-demo');
      r.onsuccess = r.onerror = r.onblocked = () => resolve();
    });
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: HOME })).toBeVisible({ timeout: 60_000 });
}

export async function signInAs(page: Page, username: string): Promise<void> {
  await page.goto('/#/signin');
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('PIN').fill(PIN);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('#page-title')).toBeVisible();
}

export async function signOut(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: HOME })).toBeVisible();
}

/** Nairobi date `n` days from today, as the demo sees it. */
export async function nairobiPlus(page: Page, n: number): Promise<string> {
  return page.evaluate((days) => {
    const t = Date.now() + 3 * 3_600_000 + days * 86_400_000;
    return new Date(t).toISOString().slice(0, 10);
  }, n);
}

/** The number in the "days to own" figure. */
export async function daysToOwn(page: Page): Promise<number> {
  return Number(await page.getByTestId('days-to-own').locator('.hero-num').innerText());
}

export const kes = (text: string): number => Number(text.replace(/[^\d]/g, ''));

/** Turns `/contracts/@Juma/statement` into `/contracts/6/statement`, asking the page's own API (signed in as staff). */
export async function resolveHash(page: Page, hash: string): Promise<string> {
  const m = /@([A-Za-z]+)/.exec(hash);
  if (!m) return hash;
  const id = await page.evaluate(async (name) => {
    const res = await fetch('/api/contracts');
    const rows = (await res.json()).data as { id: number; riderName: string }[];
    return rows.find((r) => r.riderName.startsWith(name))?.id ?? 0;
  }, m[1] as string);
  return hash.replace(`@${m[1]}`, String(id));
}
