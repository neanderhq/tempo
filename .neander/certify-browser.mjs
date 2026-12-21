import { verifyBrowser } from '/certification-browser/probe.mjs';

export async function checkTimesheet(origin, cookie, { original, originalTask, destination, destinationTask, notes }) {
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
    check('corrected-row-persists-after-reload', rowText.includes(destination.name) && rowText.includes(destinationTask.name) && rowText.includes('1h 15m'));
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
  });
  return created;
}
