import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const galleryScreens = [
  ['/', 'Timesheet', 'cover'],
  ['/approvals', 'Approvals', 'review'],
  ['/reports', 'Reports', 'reports'],
  ['/settings/general', 'General', 'settings'],
];

export async function reviewTemplateScreens(page, origin, capture, { gallery = false } = {}) {
  if (capture) await mkdir(gallery ? capture : join(capture, 'screenshots'), { recursive: true });
  // 'networkidle' can pass before a slow page has asked for its lists, so every request is counted here.
  const running = new Set();
  let last = Date.now();
  page.on('request', request => { running.add(request); last = Date.now(); });
  const done = request => { running.delete(request); last = Date.now(); };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  const settled = async () => {
    const limit = Date.now() + 30_000;
    while (running.size || Date.now() - last < 750) {
      assert.ok(Date.now() < limit, 'The page kept loading');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  };
  for (const [route, heading, filename] of galleryScreens) {
    running.clear();
    await page.goto(new URL(route, origin).href);
    await page.getByRole('heading', { name: heading, exact: true }).waitFor();
    if (filename === 'cover') assert.equal(await page.title(), 'Timesheet · Neander Time Tracking');
    await page.locator('main :is(tbody tr, [data-setting-rows])').first().waitFor();
    await page.waitForLoadState('networkidle');
    await settled();
    if (gallery) {
      await verifyGalleryContent(page, filename);
      // A page that was drawn in steps can differ by one color level at round edges. One full redraw makes every take the same.
      await page.evaluate(async () => {
        const drawn = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        document.documentElement.style.visibility = 'hidden';
        await drawn();
        document.documentElement.style.visibility = '';
        await drawn();
      });
      await page.screenshot({ path: join(capture, filename + '.png'), animations: 'disabled', caret: 'hide' });
    } else if (capture) {
      const path = filename === 'cover' ? 'thumbnail.png' : join('screenshots', filename + '.png');
      await page.screenshot({ path: join(capture, path), animations: 'disabled' });
    }
  }
}

async function verifyGalleryContent(page, filename) {
  switch (filename) {
    case 'cover':
      await page.getByRole('form', { name: 'Add time' }).waitFor();
      break;
    case 'review':
      await page.locator('main tbody').getByText('Maya Singh').first().waitFor();
      break;
    case 'reports':
      for (const title of ['People', 'Projects', 'Clients', 'Tasks']) {
        await page.getByRole('region', { name: title }).locator('tbody tr').first().waitFor();
      }
      break;
    case 'settings':
      await page.getByRole('main').getByText('Northstar Studio').first().waitFor();
      break;
  }
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (const weight of [400, 500, 600]) {
      const faces = await document.fonts.load(`${weight} 16px Inter`, 'Tempo');
      if (!faces.length) throw new Error('Gallery requires the bundled Inter font');
    }
  });
  assert.equal(await page.locator('main [role=alert]:visible').count(), 0, `${filename} shows an error`);
  const text = await page.locator('body').innerText();
  assert.doesNotMatch(text, /could not be loaded|No time in this period|Nothing waits for you/i);
  assert.match(text, /Northstar Studio/);
  const addresses = text.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi) ?? [];
  assert.ok(addresses.every(address => address.endsWith('@tempo.test')), `${filename} shows a non-fixture address`);
}
