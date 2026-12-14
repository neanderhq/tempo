import { verifyBrowser } from '/certification-browser/probe.mjs';

export async function checkTimesheet(origin, cookie) {
  await verifyBrowser({ origin, cookie, scenario: 'tempo-timesheet-phone' }, async (page, check) => {
    await page.goto('/', { waitUntil: 'load' });
    await page.getByRole('heading', { name: 'Weekly timesheet' }).waitFor();
    const date = page.getByLabel('Work date', { exact: true });
    const submit = page.getByRole('button', { name: 'Submit week', exact: true });
    for (const { width, height } of [{ width: 320, height: 568 }, { width: 375, height: 667 }]) {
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
      check(`disabled-submit-${width}`, await submit.isDisabled() &&
        await submit.evaluate(node => Number(getComputedStyle(node).opacity) < 1));
    }
  });
}
