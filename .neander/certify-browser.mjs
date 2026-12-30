import { readFile } from 'node:fs/promises';
import { verifyBrowser } from '/certification-browser/probe.mjs';

export async function checkTimesheet(origin, cookie, { reviewerCookie, original, originalTask, destination, destinationTask, notes }) {
  let created;
  await verifyBrowser({ origin, cookie, scenario: 'tempo-timesheet-phone' }, async (page, check) => {
    await page.goto('/', { waitUntil: 'load' });
    await page.getByRole('heading', { name: 'Timesheet', exact: true }).waitFor();
    const date = page.locator('#add-day');
    const submit = page.getByRole('button', { name: 'Submit week', exact: true });
    const phoneViewports = [{ width: 320, height: 568 }, { width: 375, height: 667 }];
    for (const { width, height } of phoneViewports) {
      await page.setViewportSize({ width, height });
      const layout = await date.evaluate(node => {
        const box = node.getBoundingClientRect();
        const form = node.closest('form').getBoundingClientRect();
        const style = getComputedStyle(node);
        return {
          fits: box.left >= form.left - 1 && box.right <= form.right + 1 &&
            box.left >= -1 && box.right <= window.innerWidth + 1,
          fontSize: parseFloat(style.fontSize),
        };
      });
      check(`date-fits-${width}`, layout.fits);
      check(`date-readable-${width}`, layout.fontSize >= 14);
      const scale = await page.evaluate(() => visualViewport.scale);
      await date.focus();
      check(`date-focus-scale-${width}`, await page.evaluate(before =>
        Math.abs(visualViewport.scale - before) < 0.01, scale));
      await date.blur();
    }

    const responseFor = (method, path) => page.waitForResponse((response) =>
      new URL(response.url()).origin === origin && new URL(response.url()).pathname === path && response.request().method() === method);
    // Our own lists open below their field.
    const pick = async (field, name) => { await field.click(); await page.getByRole('option', { name }).first().click(); };
    const add = page.getByRole('form', { name: 'Add time' });
    await pick(add.locator('#add-project'), original.name);
    await pick(add.locator('#add-task'), originalTask.name);
    await add.getByLabel('Time', { exact: true }).fill('0:30');
    const [added] = await Promise.all([responseFor('POST', '/api/time-entries'), add.getByRole('button', { name: 'Add time' }).click()]);
    check('saved-manual-entry-created', added.status() === 201);
    created = await added.json();

    const row = page.locator('main tbody tr');
    const actions = row.getByRole('button', { name: /^Actions for/ });
    await actions.click();
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    const edit = page.getByRole('dialog', { name: 'Edit time' });
    check('saved-manual-entry-prefilled', (await edit.locator('#edit-project').innerText()).includes(original.name) &&
      (await edit.locator('#edit-task').innerText()).includes(originalTask.name) && /^0:30$|^0h 30m$/.test(await edit.getByLabel('Time', { exact: true }).inputValue()));
    await pick(edit.locator('#edit-project'), destination.name);
    check('changing-project-clears-task', !(await edit.locator('#edit-task').innerText()).includes(originalTask.name));
    await pick(edit.locator('#edit-task'), destinationTask.name);
    await edit.getByLabel('Time', { exact: true }).fill('1:15');
    await edit.getByLabel('Notes').fill(notes);
    const [saved] = await Promise.all([responseFor('PATCH', '/api/time-entries'), edit.getByRole('button', { name: 'Save', exact: true }).click()]);
    check('saved-manual-entry-updated-in-place', saved.status() === 200 && (await saved.json()).id === created.id);
    await edit.waitFor({ state: 'hidden' });

    await page.reload({ waitUntil: 'load' });
    await row.filter({ hasText: notes }).waitFor();
    const rowText = await row.innerText();
    check('corrected-row-persists-after-reload', rowText.includes(destination.name) && rowText.includes(destinationTask.name) && rowText.includes('1h 15m') && /not billable/i.test(rowText));
    check('week-has-one-entry-after-correction', await row.count() === 1);
    const totals = page.getByRole('group', { name: 'Show one day' }).getByRole('button');
    const totalTexts = await totals.allInnerTexts();
    check('corrected-daily-total', totalTexts.slice(1).filter(text => text.includes('1h 15m')).length === 1);
    check('corrected-weekly-total', totalTexts[0].includes('1h 15m'));

    const [submitted] = await Promise.all([responseFor('POST', '/api/timesheets'), submit.click()]);
    check('corrected-week-submitted', submitted.status() === 200 && (await submitted.json()).state === 'submitted');
    await page.getByRole('button', { name: 'Take back', exact: true }).waitFor();
    check('submitted-entry-edit-disabled', await actions.count() === 0);
    for (const { width, height } of phoneViewports) {
      await page.setViewportSize({ width, height });
      check(`submitted-add-${width}`, await add.getByRole('button', { name: 'Add time' }).isDisabled());
    }

    const context = page.context();
    await context.clearCookies();
    await context.addCookies(reviewerCookie.split('; ').map(pair => {
      const delimiter = pair.indexOf('=');
      return { name: pair.slice(0, delimiter), value: pair.slice(delimiter + 1), url: origin };
    }));
    await page.goto('/reports', { waitUntil: 'load' });
    await page.getByRole('heading', { name: 'Reports', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Export' }).click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('menuitem', { name: 'Entries of this period (CSV)' }).click(),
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
