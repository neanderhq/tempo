import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

const galleryScreens = [
  ['/', 'Weekly timesheet', 'cover'],
  ['/review', 'Review queues', 'review'],
  ['/reports', 'Reports', 'reports'],
  ['/settings', 'Settings', 'settings'],
];

export async function reviewTemplateScreens(page, origin, capture, { gallery = false } = {}) {
  if (capture) await mkdir(gallery ? capture : join(capture, 'screenshots'), { recursive: true });
  for (const [route, heading, filename] of galleryScreens) {
    await page.goto(new URL(route, origin).href);
    await page.getByRole('heading', { name: heading, exact: true }).waitFor();
    if (filename === 'cover') {
      await page.getByLabel('Timer project').locator('option').nth(1).waitFor({ state: 'attached' });
      await page.locator('.entry-row').first().waitFor();
      assert.equal(await page.title(), 'Timesheet · Neander Time Tracking');
    } else {
      await page.waitForFunction(() => !document.body.textContent.includes('Loading your workspace…'));
      await page.locator('table, .review-row, .settings-grid').first().waitFor();
    }
    if (gallery) {
      await verifyGalleryContent(page, filename);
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
      await page.getByText('Discovery workshop', { exact: false }).first().waitFor();
      break;
    case 'review':
      await page.getByRole('button', { name: 'Approve', exact: true }).first().waitFor();
      await page.getByRole('combobox', { name: 'Client', exact: true }).locator('option', { hasText: 'Harbor Market' }).waitFor({ state: 'attached' });
      break;
    case 'reports':
      for (const title of ['By person', 'By project', 'By client', 'By task']) {
        await page.getByRole('region', { name: title }).locator('tbody tr').first().waitFor();
      }
      break;
    case 'settings':
      await page.getByRole('heading', { name: 'Company settings' }).waitFor();
      await page.getByLabel('Fallback approver').locator('option', { hasText: 'Avery Chen' }).waitFor({ state: 'attached' });
      await page.getByText('Chromium on Linux · This device', { exact: true }).waitFor();
      break;
  }
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (const weight of [400, 500, 600]) {
      const faces = await document.fonts.load(`${weight} 16px Inter`, 'Tempo');
      if (!faces.length) throw new Error('Gallery requires the bundled Inter font');
    }
  });
  assert.equal(await page.locator('.error-message:visible').count(), 0, `${filename} shows an error`);
  const text = await page.locator('body').innerText();
  assert.doesNotMatch(text, /Loading your workspace|Could not load|No active sessions|No time in this period/i);
  assert.match(text, /Northstar Studio/);
  const addresses = text.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi) ?? [];
  assert.ok(addresses.every(address => address.endsWith('@tempo.test')), `${filename} shows a non-fixture address`);
}
