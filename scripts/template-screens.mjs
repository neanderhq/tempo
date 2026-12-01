import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

export async function reviewTemplateScreens(page, origin, capture) {
  await page.goto(origin);
  await page.getByRole('heading', { name: 'Weekly timesheet', exact: true }).waitFor();
  await page.getByLabel('Timer project').locator('option').nth(1).waitFor({ state: 'attached' });
  await page.locator('.entry-row').first().waitFor();
  assert.equal(await page.title(), 'Timesheet · Tempo');
  if (capture) { await mkdir(join(capture, 'screenshots'), { recursive: true }); await page.screenshot({ path: join(capture, 'thumbnail.png'), animations: 'disabled' }); }
  for (const [route, heading, filename] of [['/review', 'Review queues', 'review'], ['/reports', 'Reports', 'reports'], ['/settings', 'Settings', 'settings']]) {
    await page.goto(origin + route);
    await page.getByRole('heading', { name: heading, exact: true }).waitFor();
    await page.waitForFunction(() => !document.body.textContent.includes('Loading your workspace…'));
    await page.locator('table, .review-row, .settings-grid').first().waitFor();
    if (capture) await page.screenshot({ path: join(capture, 'screenshots', filename + '.png'), animations: 'disabled' });
  }
}
