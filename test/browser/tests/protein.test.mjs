// Protein per franc (showProtein): with the setting on, under the price of each dish whose
// portion weight is known, the grams of protein a franc buys, for the visitor's price group.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESKTOP, inEachBrowser, launch } from './helpers.mjs';

const ready = (page) => page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
// The protein shown per dish, by name, without what only screen readers hear: '' where none shows.
const shown = (page) => page.$$eval('.dishes[data-meal="lunch"] > .dish', (dishes) => Object.fromEntries(dishes.map((d) => {
  const value = d.querySelector('.protein-value')?.cloneNode(true);
  value?.querySelector('.sr-only').remove();
  return [d.querySelector('.name-text').textContent, value?.textContent ?? ''];
})));

inEachBrowser((t) => {
  test('protein per franc shows under the price once turned on, for the price group', async () => {
    const s = await launch(t, DESKTOP);
    try {
      const { page } = s;
      await page.goto(`${t.site.url}/`);
      await ready(page);
      await page.evaluate(() => document.getElementById('tip-window').close()); // the welcome, over the page
      // The test site: the second dish of each meal has nutrition values (protein 6 g per 100 g),
      // with the portion's weight (350 g) in every other canteen; it costs 7.50 for students
      // and 9.00 for staff.
      const off = await shown(page);
      assert.ok(Object.values(off).every((v) => v === ''), 'off until turned on');
      await page.click('#open-settings');
      await page.click('#settings [data-setting="protein"]');
      assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('mp')))).protein, true);
      let on = await shown(page);
      const withValue = Object.entries(on).filter(([, v]) => v !== '');
      assert.ok(withValue.length > 0);
      for (const [name, value] of Object.entries(on)) {
        const portion = await page.$eval(`.dish[data-name="${name}"]`, (d) => d.dataset.portion || '');
        assert.equal(value, portion && name.includes('lunch 2') ? `${(6 * 3.5 / 7.5).toFixed(1)} g/CHF` : '', name);
      }
      // Screen readers hear "2.8 g Protein/CHF".
      assert.equal(await page.locator('.protein-value .sr-only [lang="en"]').first().textContent(), 'Protein');
      // Staff prices: less protein a franc.
      await page.click('#settings [data-setting="price"] [value="staff"]');
      on = await shown(page);
      assert.ok(Object.values(on).filter(Boolean).every((v) => v === `${(6 * 3.5 / 9).toFixed(1)} g/CHF`), JSON.stringify(on));
      // And gone again.
      await page.click('#settings [data-setting="protein"]');
      assert.ok(Object.values(await shown(page)).every((v) => v === ''));
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
