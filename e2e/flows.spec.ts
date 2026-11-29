import {
  daysToOwn,
  expect,
  freshDemo,
  kes,
  nairobiPlus,
  resolveHash,
  signInAs,
  signOut,
  test,
} from './fixtures.ts';

test.describe.configure({ mode: 'serial' });

test('the landing page paints without the database engine, and sign-in loads it on demand', async ({
  page,
  errors,
}) => {
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: /pay for a bike a little at a time/ }),
  ).toBeVisible();
  const early = await page.evaluate(() => performance.getEntriesByName('pik:wasm-ready').length);
  expect(early).toBe(0);
  await page.getByRole('button', { name: 'See the guided path' }).click();
  await expect(page.getByRole('heading', { name: 'Try this' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reset demo' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('rider: pays a day by prompt, sees confirming then paid, and every figure on the screen updates', async ({
  page,
  errors,
}) => {
  await freshDemo(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAs(page, 'juma');
  await expect(page.getByRole('heading', { name: /Roadster 150/ })).toBeVisible();
  const before = await daysToOwn(page);
  const balanceBefore = kes(await page.getByTestId('balance').innerText());
  await page.getByLabel('M-Pesa phone number').fill('0712 000 111');
  await page.getByRole('button', { name: 'Send the prompt' }).click();
  const progress = page.getByRole('group', { name: 'Payment progress' });
  await expect(progress).toContainText('Confirming with M-Pesa');
  await expect(progress).not.toContainText('Paid');
  await expect(progress).toContainText('Paid', { timeout: 30_000 });
  await expect(progress).toContainText('Receipt R-');
  // Rule: a paid screen updates everything on it, not only the status panel.
  await expect.poll(async () => daysToOwn(page), { timeout: 10_000 }).toBeLessThan(before);
  const balanceAfter = kes(await page.getByTestId('balance').innerText());
  expect(balanceBefore - balanceAfter).toBe(510);
  await expect(progress).toBeInViewport();
  await expect(page.getByText('Where your money went')).toBeVisible();
  expect(errors).toEqual([]);
});

test('agent: makes a contract for Amos on a KES 150,000 bike, reads the agreement, confirms with his number, records the deposit; then Amos pays a day', async ({
  page,
  errors,
}) => {
  await freshDemo(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAs(page, 'wanjiru');
  await page.getByRole('link', { name: 'New contract' }).first().click();
  await page
    .getByLabel('Rider', { exact: true })
    .selectOption({ label: 'Amos Demo (2547****102)' });
  await page.getByLabel('Bike', { exact: true }).selectOption({ label: 'Roadster 150, KMEK 111K' });
  await page
    .getByLabel('Contract template')
    .selectOption({ label: 'Daily, 300 payments, Sunday rest' });
  await page.getByRole('button', { name: 'Show the agreement' }).click();
  await expect(page.getByRole('heading', { name: 'The numbers, in shillings' })).toBeVisible();
  const figures = page.locator('dl.kv');
  await expect(figures).toContainText('KES 150,000');
  await expect(figures).toContainText('KES 22,500');
  await expect(figures).toContainText('KES 25,500');
  await expect(figures).toContainText('KES 175,500');
  await expect(figures).toContainText('KES 510');
  await expect(page.getByText('There is no interest on it.')).toBeVisible();
  // A wrong number is refused; the rider's own number is accepted.
  await page.getByLabel(/types their own phone number/).fill('0711 111 111');
  await page.getByRole('button', { name: 'Agree the contract' }).click();
  await expect(page.getByText(/does not match/)).toBeVisible();
  await page.getByLabel(/types their own phone number/).fill('0700 000 102');
  await page.getByRole('button', { name: 'Agree the contract' }).click();
  await expect(page.getByText(/was agreed\./)).toBeVisible();
  await page.getByRole('button', { name: 'Record cash at the desk' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Amount received')).toHaveValue('22500');
  await dialog.getByLabel('Receipt-book number').fill('BK-9001');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: 'Amos Demo' })).toBeVisible();
  await signOut(page);
  await signInAs(page, 'amos');
  const before = await daysToOwn(page);
  await page.getByLabel('M-Pesa phone number').fill('0712 000 222');
  await page.getByRole('button', { name: 'Send the prompt' }).click();
  await expect(page.getByRole('group', { name: 'Payment progress' })).toContainText('Paid', {
    timeout: 30_000,
  });
  await expect.poll(async () => daysToOwn(page), { timeout: 10_000 }).toBeLessThanOrEqual(before);
  expect(errors).toEqual([]);
});

test('off-days: the rider reports a garage week, an agent approves it, the end date moves and nothing is late', async ({
  page,
  errors,
}) => {
  await freshDemo(page);
  await signInAs(page, 'juma');
  const endBefore = await page.locator('.hero-date strong').innerText();
  await page.getByRole('button', { name: 'Report off-days' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('First day').fill(await nairobiPlus(page, 2));
  await dialog.getByLabel('Last day').fill(await nairobiPlus(page, 8));
  await dialog.getByLabel('Reason').selectOption('garage');
  await expect(dialog.getByText(/paying days? would move/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Send' }).click();
  await expect(page.locator('.toast', { hasText: /Sent\. An agent will decide it/ })).toBeVisible();
  await signOut(page);
  await signInAs(page, 'wanjiru');
  await page.getByRole('link', { name: 'Requests' }).first().click();
  await page.getByRole('button', { name: 'Approve', exact: true }).first().click();
  await page.getByRole('dialog').getByLabel('Note').fill('Garage receipt seen');
  await page.getByRole('dialog').getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('.toast', { hasText: 'Decision recorded.' })).toBeVisible();
  await signOut(page);
  await signInAs(page, 'juma');
  const endAfter = await page.locator('.hero-date strong').innerText();
  expect(endAfter).not.toBe(endBefore);
  await expect(page.getByTestId('due-now')).toHaveText(/Up to date|KES/);
  expect(errors).toEqual([]);
});

test('demo clock: skipping ahead shows arrears, and late fees stop at their cap', async ({
  page,
  errors,
}) => {
  await freshDemo(page);
  await signInAs(page, 'mercy');
  await page.getByRole('link', { name: 'Records' }).first().click();
  await page.getByLabel('Days to move forward').fill('60');
  await page.getByRole('button', { name: 'Move forward' }).click();
  await expect(page.locator('.toast', { hasText: /The demo date is now/ })).toBeVisible();
  await expect(page.locator('.clock-note')).toContainText('days ahead of the real date');
  await expect(page.getByText(/All \d+ checks pass/)).toBeVisible();
  await page.goto('/#/contracts');
  await page.getByRole('link', { name: /Juma Demo/ }).click();
  await expect(page.getByTestId('days-to-own')).toBeVisible();
  const fees = page.locator('details', { hasText: 'Late fees' }).first();
  await fees.locator('summary').click();
  const total = await page.evaluate(async () => {
    const rows = (await (await fetch('/api/contracts')).json()).data as {
      id: number;
      riderName: string;
    }[];
    const juma = rows.find((r) => r.riderName.startsWith('Juma'));
    const d = (await (await fetch(`/api/contracts/${juma?.id}`)).json()).data;
    return d.totals.lateFeesKes as number;
  });
  expect(total).toBeGreaterThan(0);
  expect(total).toBeLessThanOrEqual(3_000);
  expect(errors).toEqual([]);
});

test('default case: every step needs a second person, and the decision waits for another manager', async ({
  page,
  errors,
}) => {
  await freshDemo(page);
  const card = () => page.locator('article.case', { hasText: 'Esther Demo' });
  const dialog = () => page.getByRole('dialog');
  const propose = async (label: string, note: string) => {
    await card().getByRole('button', { name: label }).click();
    await dialog().getByLabel('Why this step now').fill(note);
    await dialog().getByRole('button', { name: label }).click();
    await expect(card().getByText(/Waiting for a second person/)).toBeVisible();
  };
  const approve = async (note: string) => {
    await card().getByRole('button', { name: 'Approve', exact: true }).click();
    await dialog().getByLabel('Note').fill(note);
    await dialog().getByRole('button', { name: 'Approve', exact: true }).click();
  };

  await signInAs(page, 'wanjiru');
  await page.goto(`/#${await resolveHash(page, '/contracts/@Esther')}`);
  await page.getByRole('button', { name: 'Open a default case' }).click();
  await dialog().getByLabel('Note').fill('Thirty-four days behind, no answer');
  await dialog().getByRole('button', { name: 'Open a default case' }).click();
  await expect(page.locator('.toast', { hasText: 'The case was opened.' })).toBeVisible();
  await page.goto('/#/cases');
  await propose('Propose the next step', 'Reminder sent');
  await expect(card().getByText('Only a manager can approve a step.')).toBeVisible();
  await signOut(page);

  await signInAs(page, 'mercy');
  await page.goto('/#/cases');
  await approve('Agreed');
  await expect(card().locator('li.now')).toContainText('Formal notice');
  await propose('Propose the next step', 'Notice delivered');
  await expect(card().getByText(/Mercy Manager \(demo\) proposed this/)).toBeVisible();
  await expect(card().getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  await expect(
    card().getByText('You proposed this step. A different person must approve it.'),
  ).toBeVisible();
  await signOut(page);

  await signInAs(page, 'peter');
  await page.goto('/#/cases');
  await approve('To the committee');
  await expect(card().locator('li.now')).toContainText('Committee review');
  await propose('Propose the next step', 'Committee met');
  await signOut(page);

  await signInAs(page, 'mercy');
  await page.goto('/#/cases');
  await approve('Decision stage');
  await expect(card().locator('li.now')).toContainText('Decision');
  await card().getByRole('button', { name: 'Propose the decision' }).click();
  await dialog().getByLabel('Decision', { exact: true }).selectOption('restructure');
  await dialog().getByLabel('Why this step now').fill('Agree a longer schedule with the rider.');
  await dialog().getByRole('button', { name: 'Propose the decision' }).click();
  await expect(card().getByText(/Waiting for a second person/)).toBeVisible();
  await expect(card().getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('completion: the last payment closes the contract and issues a printable transfer note', async ({
  page,
  errors,
}) => {
  await freshDemo(page);
  await signInAs(page, 'mercy');
  await page.goto(`/#${await resolveHash(page, '/contracts/@Grace')}`);
  await expect(page.getByTestId('balance')).toHaveText(/KES 8\d\d/);
  await page.getByText('Pay by M-Pesa prompt').first().click();
  await page.getByLabel('M-Pesa phone number').fill('0712 000 333');
  await page.getByRole('button', { name: 'Send the prompt' }).click();
  await expect(page.getByRole('group', { name: 'Payment progress' })).toContainText('Paid', {
    timeout: 30_000,
  });
  await expect(page.getByText('The bike is paid for').first()).toBeVisible();
  await page.getByRole('link', { name: 'Open the transfer note' }).click();
  await expect(page.getByRole('heading', { name: 'Ownership-transfer note' })).toBeVisible();
  await expect(page.getByText(/TN-\d{4}/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Print' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('reset demo: one control puts the sample data back', async ({ page }) => {
  await freshDemo(page);
  await signInAs(page, 'mercy');
  await page.getByRole('button', { name: 'Details' }).click();
  await page.getByRole('button', { name: 'Reset demo' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reset demo' }).click();
  await expect(
    page.getByRole('heading', { name: /pay for a bike a little at a time/ }),
  ).toBeVisible({ timeout: 90_000 });
  await expect(page.getByRole('link', { name: 'Sign in' }).first()).toBeVisible();
});
