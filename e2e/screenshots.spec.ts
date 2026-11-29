import type { Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import {
  expect,
  freshDemo,
  nairobiPlus,
  resolveHash,
  signInAs,
  signOut,
  test,
} from './fixtures.ts';
import { VIEWS } from './views.ts';

const DIR = 'docs/screenshots';
const SCHEMES = ['light', 'dark'] as const;
const CORE_WIDTHS = [320, 390, 768, 1440];
const ALL_WIDTHS = [320, 360, 390, 412, 768, 1024, 1280, 1440, 1920];
/** Views that carry the main flows are shot at every width in the matrix. */
const MATRIX_VIEWS = new Set(['rider-juma', 'calls', 'contract-agent', 'dashboard']);

async function shoot(page: Page, name: string, widths: number[], height = 900): Promise<void> {
  for (const width of widths)
    for (const scheme of SCHEMES) {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await page.waitForTimeout(150);
      await page.screenshot({
        path: `${DIR}/${name}-${width}-${scheme}.png`,
        animations: 'disabled',
      });
    }
}

test('screenshots of every view, light and dark, at the matrix widths', async ({ page }) => {
  test.setTimeout(1_500_000);
  mkdirSync(DIR, { recursive: true });
  await freshDemo(page);
  await page.setViewportSize({ width: 390, height: 900 });

  const roles = [...new Set(VIEWS.map((v) => v.as))];
  for (const role of roles) {
    if (role) await signInAs(page, role);
    for (const view of VIEWS.filter((v) => v.as === role)) {
      await page.goto(`/#${await resolveHash(page, view.hash)}`);
      await expect(page.locator('#page-title')).toBeVisible({ timeout: 60_000 });
      await shoot(page, view.name, MATRIX_VIEWS.has(view.name) ? ALL_WIDTHS : CORE_WIDTHS);
    }
    if (role) await signOut(page);
  }

  // States.
  await page.goto('/#/signin');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('This is needed.').first()).toBeVisible();
  await shoot(page, 'state-form-error', [390]);

  await page.getByRole('button', { name: 'Details' }).click();
  await shoot(page, 'state-demo-details', [390]);
  await page.getByRole('button', { name: 'Details' }).click();

  await signInAs(page, 'juma');
  await page.getByLabel('M-Pesa phone number').fill('0712 000 111');
  await page.getByRole('button', { name: 'Send the prompt' }).click();
  await expect(page.getByRole('group', { name: 'Payment progress' })).toContainText(
    'Confirming with M-Pesa',
  );
  await shoot(page, 'state-confirming', [390]);
  await expect(page.getByRole('group', { name: 'Payment progress' })).toContainText('Paid', {
    timeout: 30_000,
  });
  await shoot(page, 'state-paid', [390, 1440]);

  await page.getByRole('button', { name: 'Report off-days' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('First day').fill(await nairobiPlus(page, 2));
  await dialog.getByLabel('Last day').fill(await nairobiPlus(page, 8));
  await expect(dialog.getByText(/paying days? would move/)).toBeVisible();
  await shoot(page, 'state-off-days-dialog', [390]);
  await page.keyboard.press('Escape');
  await signOut(page);

  await signInAs(page, 'wanjiru');
  await page.goto('/#/contracts/new');
  await page
    .getByLabel('Rider', { exact: true })
    .selectOption({ label: 'Amos Demo (2547****102)' });
  await page.getByLabel('Bike', { exact: true }).selectOption({ label: 'Roadster 150, KMEK 111K' });
  await page
    .getByLabel('Contract template')
    .selectOption({ label: 'Daily, 300 payments, Sunday rest' });
  await page.getByRole('button', { name: 'Show the agreement' }).click();
  await expect(page.getByRole('heading', { name: 'The agreement, in plain words' })).toBeVisible();
  await shoot(page, 'state-agreement', [390, 1440], 1100);
  await signOut(page);

  await signInAs(page, 'amos');
  await shoot(page, 'state-first-use-no-contract', [390]);
  await signOut(page);

  await signInAs(page, 'mercy');
  await page.goto('/#/records');
  await page.getByLabel('Days to move forward').fill('45');
  await page.getByRole('button', { name: 'Move forward' }).click();
  await expect(page.locator('.toast', { hasText: /The demo date is now/ })).toBeVisible();
  await shoot(page, 'state-demo-clock', [390, 1440]);
  await page.goto('/#/receipt/1');
  await expect(page.locator('#page-title')).toBeVisible();
  await page.emulateMedia({ media: 'print', colorScheme: 'light' });
  await page.setViewportSize({ width: 800, height: 1000 });
  await page.screenshot({ path: `${DIR}/print-receipt.png` });
  await page.emulateMedia({ media: 'screen' });
});
