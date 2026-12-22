import { readFile } from 'node:fs/promises';
import { verifyBrowser } from '/certification-browser/probe.mjs';

export async function checkTimesheet(origin, cookie, { reviewerCookie, original, originalTask, destination, destinationTask, notes }) {
  let created;
  await verifyBrowser({ origin, cookie, scenario: 'tempo-timesheet-phone' }, async (page, check) => {
    await page.goto('/', { waitUntil: 'load' });
    await page.getByRole('heading', { name: 'Weekly timesheet' }).waitFor();
    const date = page.getByLabel('Work date', { exact: true });
    const submit = page.getByRole('button', { name: 'Submit week', exact: true });
    const phoneViewports = [{ width: 320, height: 568 }, { width: 375, height: 667 }];
    for (const { width, height } of phoneViewports) {
      await page.setViewportSize({ width, height });
      const layout = await date.evaluate(node => {
        const box = node.getBoundingClientRect();
        const form = node.form.getBoundingClientRect();
        const style = getComputedStyle(node);
        return {
          fits: box.left >= form.left - 1 && box.right <= form.right + 1 &&
            box.left >= -1 && box.right <= window.innerWidth + 1,
          fontSize: parseFloat(style.fontSize),
          appearance: style.appearance,
        };
      });
      check(`date-fits-${width}`, layout.fits);
      check(`date-readable-${width}`, layout.fontSize >= 16 && layout.appearance === 'none');
      const scale = await page.evaluate(() => visualViewport.scale);
      await date.focus();
      check(`date-focus-scale-${width}`, await page.evaluate(before =>
        Math.abs(visualViewport.scale - before) < 0.01, scale));
      await date.blur();
    }

    const responseFor = (method, path) => page.waitForResponse((response) =>
      new URL(response.url()).origin === origin && new URL(response.url()).pathname === path && response.request().method() === method);
    const add = page.getByRole('form', { name: 'Add time entry' });
    await add.getByLabel('Entry project').selectOption(original.id);
    await add.getByLabel('Entry task').selectOption(originalTask.id);
    await add.getByLabel('Duration', { exact: true }).fill('0:30');
    const [added] = await Promise.all([responseFor('POST', '/api/time-entries'), add.getByRole('button', { name: 'Add entry' }).click()]);
    check('saved-manual-entry-created', added.status() === 201);
    created = await added.json();

    await page.getByRole('button', { name: `Edit entry for ${original.name} on ${created.workDate}` }).click();
    const edit = page.getByRole('form', { name: 'Edit time entry' });
    check('saved-manual-entry-prefilled', await edit.getByLabel('Edit project').inputValue() === original.id &&
      await edit.getByLabel('Edit task').inputValue() === originalTask.id && await edit.getByLabel('Edit duration').inputValue() === '0:30');
    await edit.getByLabel('Edit project').selectOption(destination.id);
    check('changing-project-clears-task', await edit.getByLabel('Edit task').inputValue() === '');
    await edit.getByLabel('Edit task').selectOption(destinationTask.id);
    await edit.getByLabel('Edit duration').fill('1:15');
    await edit.getByLabel('Edit notes').fill(notes);
    const [saved] = await Promise.all([responseFor('PATCH', '/api/time-entries'), edit.getByRole('button', { name: 'Save changes' }).click()]);
    check('saved-manual-entry-updated-in-place', saved.status() === 200 && (await saved.json()).id === created.id);
    await edit.waitFor({ state: 'hidden' });

    await page.reload({ waitUntil: 'load' });
    const row = page.locator('.entry-row').filter({ hasText: notes });
    await row.waitFor();
    const rowText = await row.innerText();
    check('corrected-row-persists-after-reload', rowText.includes(destination.name) && rowText.includes(destinationTask.name) && rowText.includes('1h 15m') && rowText.includes('non-billable'));
    check('week-has-one-entry-after-correction', await page.locator('.entry-row').count() === 1 &&
      await page.getByText('1 entry', { exact: true }).isVisible());
    check('corrected-daily-total', await page.getByRole('region', { name: 'Daily totals' }).getByText('1h 15m', { exact: true }).count() === 1);
    check('corrected-weekly-total', await page.locator('.metric-row > div').filter({ hasText: 'This week' }).getByText('1h 15m', { exact: true }).isVisible());

    const [submitted] = await Promise.all([responseFor('POST', '/api/timesheets'), submit.click()]);
    check('corrected-week-submitted', submitted.status() === 200 && (await submitted.json()).state === 'submitted');
    await page.getByRole('button', { name: 'Withdraw to edit' }).waitFor();
    check('submitted-entry-edit-disabled', await row.getByRole('button', { name: /Edit entry/ }).isDisabled());
    for (const { width, height } of phoneViewports) {
      await page.setViewportSize({ width, height });
      check(`disabled-submit-${width}`, await submit.isDisabled() &&
        await submit.evaluate(node => Number(getComputedStyle(node).opacity) < 1));
    }

    const context = page.context();
    await context.clearCookies();
    await context.addCookies(reviewerCookie.split('; ').map(pair => {
      const delimiter = pair.indexOf('=');
      return { name: pair.slice(0, delimiter), value: pair.slice(delimiter + 1), url: origin };
    }));
    await page.goto('/reports', { waitUntil: 'load' });
    await page.getByRole('heading', { name: 'Reports', exact: true }).waitFor();
    await page.getByLabel('To', { exact: true }).fill(created.workDate);
    await page.getByLabel('From', { exact: true }).fill(created.workDate);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export entries (CSV)', exact: true }).click(),
    ]);
    const csv = await readFile(await download.path(), 'utf8');
    // This disposable export holds one fictional row. The writer quotes every field.
    const [header, entry, total, trailing] = csv.trimStart().split('\r\n');
    const columns = header.split(',').map(field => field.slice(1, -1));
    const cells = (entry?.match(/"(?:[^"]|"")*"/g) ?? []).map(field => field.slice(1, -1).replaceAll('""', '"'));
    const exported = Object.fromEntries(columns.map((column, index) => [column, cells[index]]));
    check('reviewer-export-has-one-entry', download.suggestedFilename() === 'tempo-entries.csv' &&
      cells.length === columns.length && total?.startsWith('"TOTAL",') === true && trailing === '');
    check('reviewer-export-shows-submitted-correction', exported.entry_id === created.id && exported.date === created.workDate &&
      exported.project === destination.name && exported.task === destinationTask.name && exported.seconds === '4500' &&
      exported.billable_seconds === '0' && exported.notes === notes && exported.timesheet_state === 'submitted');
  });
  return created;
}
