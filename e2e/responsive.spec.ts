import { expect, freshDemo, resolveHash, signInAs, signOut, test } from './fixtures.ts';
import { VIEWS, WIDTHS } from './views.ts';

test('no horizontal scroll, and no figure breaks across lines, at any width in the matrix', async ({
  page,
}) => {
  test.setTimeout(900_000);
  await freshDemo(page);
  const roles = [...new Set(VIEWS.map((v) => v.as))];
  const problems: string[] = [];
  for (const role of roles) {
    if (role) await signInAs(page, role);
    for (const view of VIEWS.filter((v) => v.as === role)) {
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 });
        await page.goto(`/#${await resolveHash(page, view.hash)}`);
        await expect(page.locator('#page-title')).toBeVisible({ timeout: 60_000 });
        const r = await page.evaluate(() => {
          const out: string[] = [];
          const doc = document.documentElement;
          if (doc.scrollWidth > doc.clientWidth + 1)
            out.push(`horizontal scroll ${doc.scrollWidth} > ${doc.clientWidth}`);
          for (const el of document.querySelectorAll<HTMLElement>(
            '.nowrap, .num, .figure-value, .hero-num',
          )) {
            if (!el.offsetParent) continue;
            // Count the distinct lines the element's own text occupies: more than one means a figure was split.
            const tops = new Set<number>();
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
              const range = document.createRange();
              range.selectNodeContents(n);
              for (const rect of range.getClientRects())
                if (rect.width > 0) tops.add(Math.round(rect.top / 4));
            }
            if (tops.size > 1) out.push(`figure wraps: "${el.textContent?.trim().slice(0, 30)}"`);
          }
          return out;
        });
        for (const p of r) problems.push(`${view.name} @${width}: ${p}`);
      }
    }
    if (role) await signOut(page);
  }
  expect(problems).toEqual([]);
});

test('the rider screen is usable one-handed at 360 px: the pay controls are 48 px, nothing is clipped, and days to own is the first thing', async ({
  page,
}) => {
  await freshDemo(page);
  await page.setViewportSize({ width: 360, height: 740 });
  await signInAs(page, 'juma');
  await expect(page.getByTestId('days-to-own')).toBeInViewport();
  const send = page.getByRole('button', { name: 'Send the prompt' });
  await send.scrollIntoViewIfNeeded();
  const box = await send.boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(48);
  const quick = page.locator('.pay-panel .btn--small');
  const heights = await quick.evaluateAll((els) =>
    els.map((e) => e.getBoundingClientRect().height),
  );
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
  const clipped = await page
    .locator('main button, main a.btn')
    .evaluateAll(
      (els) =>
        els.filter((e) => (e as HTMLElement).offsetParent && e.scrollWidth > e.clientWidth + 1)
          .length,
    );
  expect(clipped).toBe(0);
});

test('the agent call list is usable at 390 px: each row is a card with its figures whole', async ({
  page,
}) => {
  await freshDemo(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAs(page, 'wanjiru');
  await expect(page.getByTestId('calls-summary')).toContainText('contracts are behind');
  const cards = page.locator('table.is-cards tbody tr');
  await expect(cards.first()).toBeVisible();
  expect(await cards.count()).toBeGreaterThanOrEqual(4);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});

test('the demo banner is one line on a phone and the first screen shows the product', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto('/');
  const bar = await page.locator('.demo-bar').boundingBox();
  expect(bar?.height ?? 999).toBeLessThanOrEqual(56);
  await expect(
    page.getByRole('heading', { name: /pay for a bike a little at a time/ }),
  ).toBeInViewport();
  await page.getByRole('button', { name: 'Details' }).click();
  await expect(page.getByRole('button', { name: 'Reset demo' })).toBeVisible();
  await expect(page.getByText('Try this')).toBeVisible();
});

test('200 % text size does not hide content or push the page sideways', async ({ page }) => {
  await freshDemo(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await signInAs(page, 'juma');
  await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
  await expect(page.getByTestId('days-to-own')).toBeVisible();
});

test('turning the phone to landscape keeps what was typed in the pay form', async ({ page }) => {
  await freshDemo(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAs(page, 'juma');
  await page.getByLabel('M-Pesa phone number').fill('0712 000 111');
  await page.getByLabel('Amount to pay').fill('1020');
  await page.setViewportSize({ width: 844, height: 390 });
  await expect(page.getByLabel('M-Pesa phone number')).toHaveValue('0712 000 111');
  await expect(page.getByLabel('Amount to pay')).toHaveValue('1020');
  await page.getByLabel('M-Pesa phone number').focus();
  await expect(page.getByLabel('M-Pesa phone number')).toBeInViewport();
});

test('the receipt links in the rider payment list are 48 px targets at 360 px', async ({
  page,
}) => {
  await freshDemo(page);
  await page.setViewportSize({ width: 360, height: 740 });
  await signInAs(page, 'juma');
  const links = page.locator('a.row-link');
  await expect(links.first()).toBeVisible();
  const heights = await links.evaluateAll((els) =>
    els.map((e) => e.getBoundingClientRect().height),
  );
  expect(heights.length).toBeGreaterThanOrEqual(5);
  expect(Math.min(...heights)).toBeGreaterThanOrEqual(48);
});
