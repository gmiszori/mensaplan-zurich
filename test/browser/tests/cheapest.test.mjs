// Cheapest first (sortDishes): with the setting on, each canteen's dishes by price for the
// visitor's price group; starred dishes stay on top, and dishes sold by weight go last.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inEachBrowser, openSite } from './helpers.mjs';

// The order of the first canteen's lunch, by name.
const order = (page) => page.$$eval('.canteen:first-of-type .dishes[data-meal="lunch"] > .dish', (dishes) => dishes.map((d) => d.dataset.name));

inEachBrowser((t) => {
  test('cheapest first sorts each canteen\'s dishes by price, starred ones staying on top', async () => {
    const s = await openSite(t, undefined, '10:00');
    try {
      const { page } = s;
      const before = await order(page);
      assert.ok(before.length >= 3, `dishes: ${before}`);
      // The test site's prices rise in the menu's order: the first dish is made the dearest,
      // and the second is sold by weight.
      await page.evaluate(() => {
        const [first, second] = document.querySelectorAll('.canteen:first-of-type .dishes[data-meal="lunch"] > .dish');
        first.dataset.student = '20.00';
        second.dataset.byWeight = 'true';
      });
      await page.click('#open-settings');
      await page.click('#settings [data-setting="cheapest"]');
      assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('mp')))).cheapest, true);
      assert.deepEqual(await order(page), [...before.slice(2), before[0], before[1]]);

      // Turned off: the menu's own order again.
      await page.click('#settings [data-setting="cheapest"]');
      assert.deepEqual(await order(page), before);

      // On, with the dearest dish starred: it stays on top, the others by price.
      await page.evaluate((name) => {
        const settings = JSON.parse(localStorage.getItem('mp'));
        localStorage.setItem('mp', JSON.stringify({ ...settings, cheapest: true, star: [name] }));
      }, before.at(-1));
      await page.reload();
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      assert.deepEqual(await order(page), [before.at(-1), ...before.slice(0, -1)]);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
