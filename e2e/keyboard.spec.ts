import { expect, freshDemo, signInAs, test } from './fixtures.ts';

test('the skip link, the nav and a dialog work with the keyboard alone', async ({ page }) => {
  await freshDemo(page);
  await page.reload();
  const skip = page.getByRole('link', { name: 'Skip to content' });
  await expect(skip).toBeAttached();
  const first = await page.evaluate(() =>
    document.querySelector<HTMLElement>('a[href], button')?.textContent?.trim(),
  );
  expect(first).toBe('Skip to content');
  await skip.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();

  await signInAs(page, 'juma');
  const open = page.getByRole('button', { name: 'Report off-days' });
  await open.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(open).toBeFocused();
});

test('a form shows its error next to the field and puts focus there', async ({ page }) => {
  await freshDemo(page);
  await page.goto('/#/signin');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByLabel('Username')).toBeFocused();
  await expect(page.getByText('This is needed.').first()).toBeVisible();
});

test('the whole rider payment can be done from the keyboard, and Enter sends the prompt', async ({
  page,
}) => {
  await freshDemo(page);
  await signInAs(page, 'juma');
  await page.getByLabel('M-Pesa phone number').fill('0712 000 111');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('group', { name: 'Payment progress' })).toContainText(
    'Confirming with M-Pesa',
  );
  await expect(page.getByRole('group', { name: 'Payment progress' })).toBeFocused({
    timeout: 30_000,
  });
});

test('every table that can scroll sideways can be reached with the keyboard', async ({ page }) => {
  await freshDemo(page);
  await signInAs(page, 'mercy');
  await page.goto('/#/setup');
  const regions = page.locator('.table-wrap[role="region"]');
  const n = await regions.count();
  for (let i = 0; i < n; i += 1) await expect(regions.nth(i)).toHaveAttribute('tabindex', '0');
});
