// Renders the app icons (192 and 512) and the 1280x640 social preview from small SVG/HTML sources with
// the Chromium that Playwright drives. Run: CHROME_PATH=... node scripts/make-images.mjs
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';

const exe = process.env.CHROME_PATH;
const browser = await chromium.launch(exe ? { executablePath: exe } : {});
const icon = readFileSync(new URL('../web/public/favicon.svg', import.meta.url), 'utf8');

async function render(html, width, height, out) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  await page.setContent(html);
  await page.screenshot({ path: out });
  await page.close();
}

for (const size of [192, 512]) {
  await render(
    `<body style="margin:0">${icon.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body>`,
    size,
    size,
    new URL(`../web/public/icon-${size}.png`, import.meta.url).pathname,
  );
}

const strip = [
  ['paid', 'Paid'],
  ['paid', 'Paid'],
  ['paid', 'Paid'],
  ['off', 'Off day'],
  ['off', 'Off day'],
  ['due', 'Due today'],
  ['next', 'To pay'],
  ['next', 'To pay'],
]
  .map(
    ([k, label]) =>
      `<div style="flex:1;border-top:6px solid ${k === 'paid' ? '#175c2e' : k === 'due' ? '#a8340a' : k === 'off' ? '#6b746d' : '#c5cbc1'};padding:8px 6px;font:600 17px system-ui,sans-serif;color:#151a18;background:#fbfcfa">${label}</div>`,
  )
  .join('');

const social = `<!doctype html><html><body style="margin:0;width:1280px;height:640px;background:#eef0ec;font-family:'Iowan Old Style','Palatino Linotype',Palatino,Georgia,serif;color:#151a18;position:relative;overflow:hidden">
<div style="position:absolute;left:72px;top:64px;display:flex;align-items:center;gap:20px">
  ${icon.replace('<svg ', '<svg width="84" height="84" ')}
  <div style="font-size:64px;font-weight:700;letter-spacing:-0.02em">Piki<span style="color:#a8340a">piki</span></div>
</div>
<div style="position:absolute;left:72px;top:196px;width:600px;font-size:52px;line-height:1.14;font-weight:600">Pay for the bike a little at a time, and always know how many days are left.</div>
<div style="position:absolute;left:72px;top:446px;width:600px;font-family:system-ui,sans-serif;font-size:25px;line-height:1.4;color:#414a45">Lease-to-own repayments by M&#8209;Pesa prompt. One flat finance charge, off-days that move the end date, two people for every default. A demo with invented data.</div>
<div style="position:absolute;left:72px;bottom:44px;font-family:ui-monospace,Menlo,monospace;font-size:22px;color:#414a45">TypeScript · Hono · SQLite in the browser · M&#8209;Pesa prompt</div>
<div style="position:absolute;right:72px;top:90px;width:470px;background:#fbfcfa;border:3px solid #151a18;border-top:10px solid #a8340a;padding:26px;font-family:system-ui,sans-serif;font-variant-numeric:tabular-nums">
  <div style="font:600 19px system-ui,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#414a45">Days to own</div>
  <div style="display:flex;align-items:baseline;gap:14px"><span style="font:700 120px 'Iowan Old Style',Georgia,serif;line-height:1">287</span><span style="font:32px 'Iowan Old Style',Georgia,serif">days</span></div>
  <div style="font-size:22px;color:#414a45;margin-top:6px">Expected to own it on <b style="color:#151a18">Fri 17 Sep 2027</b></div>
  <div style="display:flex;gap:6px;margin-top:26px">${strip}</div>
  <table style="width:100%;border-collapse:collapse;margin-top:22px;font-size:22px">
    <tr><td style="padding:6px 0;color:#414a45">To the bike</td><td style="text-align:right">KES 34,825</td></tr>
    <tr><td style="padding:6px 0;color:#414a45">To the finance charge</td><td style="text-align:right">KES 2,465</td></tr>
    <tr><td style="padding:6px 0;color:#414a45">To late fees</td><td style="text-align:right">KES 0</td></tr>
  </table>
</div>
</body></html>`;
mkdirSync(new URL('../docs', import.meta.url).pathname, { recursive: true });
await render(social, 1280, 640, new URL('../docs/social-preview.png', import.meta.url).pathname);
await browser.close();
