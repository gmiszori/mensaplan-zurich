// A dish whose canteen declares no allergens can't be filtered out by them: it still shows, but says
// so while the visitor filters any out, on its day, in the canteen's week and among the coming days.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inEachBrowser, openSite } from './helpers.mjs';

inEachBrowser((t) => {
  test('a dish without allergens says so while some are filtered out', async () => {
    for (const n of [0, 1]) {
      const day = new Date(Date.now() + n * 86400000);
      await t.site.unknown(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(day));
    }
    const s = await openSite(t, undefined, '10:00'); // lunch shown
    try {
      const { page } = s;
      const said = (within) => page.$$eval(`${within} .no-allergens`, (marks) => marks.filter((m) => m.checkVisibility()).map((m) => m.innerText.trim()));
      const shown = () => page.locator('.canteen:not([hidden]) .dishes:not([hidden]) > .dish:not([hidden])').count();
      const openWith = async (settings) => {
        await page.evaluate((x) => localStorage.setItem('mp', JSON.stringify({ v: 2, search: true, ...x })), settings);
        await page.reload();
        await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      };
      await openWith({});
      assert.deepEqual(await said('main'), [], 'nothing is filtered out');
      assert.equal(await shown(), 12);
      // Opened, it says that they are unknown, not that there are none.
      const unknown = page.locator('.canteen:not([hidden]) .dishes:not([hidden]) > .dish[data-allergens=""]').first();
      await unknown.locator('summary').click();
      assert.equal(await unknown.locator('.dish-detail dd').first().innerText(), 'Unknown');

      // Every other dish has gluten.
      await openWith({ hide: ['gluten'] });
      assert.equal(await shown(), 1);
      assert.deepEqual(await said('main'), ['Allergens unknown']);
      await page.locator('.canteen:not([hidden]) .canteen-name').first().click();
      await page.waitForFunction(() => document.getElementById('week').open && !document.querySelector('#week .week-dishes.loading'));
      const inWeek = await said('#week');
      assert.ok(inWeek.length >= 1 && inWeek.every((text) => text === 'Allergens unknown'), JSON.stringify(inWeek));
      await page.click('#close-week');
      await page.waitForFunction(() => !document.getElementById('week').open);
      await page.fill('#search', 'lunch');
      await page.waitForSelector('#upcoming:not([hidden]) .upcoming-dish');
      assert.deepEqual(await said('#upcoming'), ['· Allergens unknown']);

      // The page with the filters says what they can't tell.
      await page.click('#open-settings');
      await page.click('[data-open-page="hide"]');
      assert.match(await page.locator('[data-page="hide"] .choice-note').innerText(), /still show, marked "Allergens unknown"/);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  // Until the operator has decided what it is (see the admin page's tests), the name doesn't show.
  test('a dish with an allergen the site does not know says so after the others', async () => {
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(new Date());
    await t.site.allergen(day, 'Hühnerei');
    await t.site.known(day); // the test above left the dish without any
    const s = await openSite(t, undefined, '10:00');
    try {
      const { page } = s;
      // The first dish has it, the second doesn't.
      for (const [n, want] of [[0, 'Gluten, more allergens'], [1, 'Gluten']]) {
        const dish = page.locator('.canteen:not([hidden]) .dishes:not([hidden]) > .dish').nth(n);
        await dish.locator('summary').click();
        assert.equal(await dish.locator('.dish-detail dd').first().innerText(), want);
      }
      assert.doesNotMatch(await page.content(), /hühnerei/i);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
