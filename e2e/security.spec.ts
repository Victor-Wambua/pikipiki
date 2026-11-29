import { expect, freshDemo, signInAs, test } from './fixtures.ts';

test('the page contacts only its own host, and sets a strict content policy', async ({
  page,
  hosts,
}) => {
  await freshDemo(page);
  await signInAs(page, 'juma');
  const csp = await page
    .locator('meta[http-equiv="Content-Security-Policy"]')
    .getAttribute('content');
  expect(csp).toMatch(/script-src 'self' 'wasm-unsafe-eval'/);
  expect(csp).toMatch(/style-src 'self'/);
  expect(csp).toMatch(/object-src 'none'/);
  expect(csp).not.toMatch(/unsafe-inline/);
  const external = [...hosts].filter((h) => !h.startsWith('localhost'));
  expect(external).toEqual([]);
});

test('a rider name that looks like markup is shown as text and never runs', async ({ page }) => {
  await freshDemo(page);
  await signInAs(page, 'wanjiru');
  await page.goto('/#/contracts/new');
  await page.getByRole('button', { name: 'Add a rider' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('<img src=x onerror="window.__xss=1">');
  await dialog.getByLabel('Phone number').fill('0700 000 999');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await page.getByLabel('Rider', { exact: true }).selectOption({ index: 1 });
  await page.goto('/#/contracts');
  expect(
    await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
  ).toBeUndefined();
  expect(await page.locator('main img').count()).toBe(0);
  await page.goto('/#/contracts/new');
  await expect(
    page.getByLabel('Rider', { exact: true }).locator('option', { hasText: '<img src=x' }),
  ).toHaveCount(1);
});

test('a rider cannot open a manager screen, and the server also refuses it', async ({ page }) => {
  await freshDemo(page);
  await signInAs(page, 'juma');
  await page.goto('/#/dashboard');
  await expect(
    page.getByRole('heading', { name: 'Your role cannot open this screen' }),
  ).toBeVisible();
  const status = await page.evaluate(async () => (await fetch('/api/overview')).status);
  expect(status).toBe(403);
  const other = await page.evaluate(async () => (await fetch('/api/contracts/2')).status);
  expect([403, 404]).toContain(other);
});

test('an agent cannot approve a default step, and the server also refuses it', async ({ page }) => {
  await freshDemo(page);
  await signInAs(page, 'wanjiru');
  const status = await page.evaluate(async () => {
    const me = await (await fetch('/api/auth/me')).json();
    const res = await fetch('/api/cases/1/decide', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-csrf-token': me.data.csrf,
        'idempotency-key': 'e2e-agent-decide-1',
      },
      body: JSON.stringify({ approve: true, note: 'trying' }),
    });
    return res.status;
  });
  expect(status).toBe(403);
});
