import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const [first, second] = process.argv.slice(2);
assert.ok(first && second, 'Supply two gallery output directories');
const orderedNames = ['cover.png', 'review.png', 'reports.png', 'settings.png'];
const template = await readFile('.neander/template.yaml', 'utf8');
const declaredPaths = [...template.matchAll(/^(?:thumbnail:|  -) (\.neander\/[^\s]+\.png)$/gm)]
  .map(match => match[1]);
assert.deepEqual(declaredPaths, orderedNames.map(name => '.neander/screenshots/' + name));
for (const directory of [first, second]) {
  assert.deepEqual((await readdir(directory)).sort(), [...orderedNames].sort());
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const distinct = new Set();
  async function pixels(directory, name) {
    const png = await readFile(join(directory, name));
    return page.evaluate(async input => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + input;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      let varied = false;
      for (let i = 4; i < data.length && !varied; i += 4) {
        varied = data[i] !== data[0] || data[i + 1] !== data[1] || data[i + 2] !== data[2] || data[i + 3] !== data[3];
      }
      // Re-encode the decoded canvas so source PNG compression and metadata do not affect equality.
      return { width: canvas.width, height: canvas.height, varied, raster: canvas.toDataURL() };
    }, png.toString('base64'));
  }
  for (const name of orderedNames) {
    const before = await pixels(first, name);
    const after = await pixels(second, name);
    assert.deepEqual([before.width, before.height, before.varied], [1500, 1000, true], name + ' dimensions and content');
    assert.deepEqual([after.width, after.height, after.varied], [1500, 1000, true], name + ' replay dimensions and content');
    assert.ok(before.raster === after.raster, name + ' pixels changed on replay');
    assert.ok(!distinct.has(before.raster), name + ' duplicates another gallery image');
    distinct.add(before.raster);
  }
  console.info('Four distinct, populated 1500 × 1000 screenshots matched decoded pixels in manifest order');
} finally {
  await browser.close();
}
