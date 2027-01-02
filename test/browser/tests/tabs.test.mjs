// Two tabs of one browser (followTabs in sync.js): each has the settings in memory and saves them
// whole, so each has to take over what the other one saved.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESKTOP, inEachBrowser, launch, waitFor } from './helpers.mjs';

const ready = (page) => page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
const saved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('mp')));
const chainIn = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('mp-sync')));
// Presses a button of the settings, or any other, whether or not it is in sight.
const press = (page, selector) => page.evaluate((s) => document.querySelector(s).click(), selector);
const choose = (page, key, value) => press(page, `#settings [data-setting="${key}"] button[value="${value}"]`);
const glutenShown = (page) => page.$$eval('.dish[data-allergens~="gluten"]', (dishes) => dishes.some((d) => d.checkVisibility()));
const waitWithoutGluten = (page) => waitFor(page, () => ![...document.querySelectorAll('.dish[data-allergens~="gluten"]')].some((d) => d.checkVisibility()), null, { timeout: 3000 });

inEachBrowser((t) => {
  // Two tabs of the same browser, without tips. untold: the first isn't told what the other saves,
  // like one the browser has stopped.
  const openTabs = async ({ untold = false } = {}) => {
    const s = await launch(t, DESKTOP);
    await s.context.addInitScript(() => {
      if (!localStorage.getItem('mp-tips')) localStorage.setItem('mp-tips', JSON.stringify({ done: ['welcome', 'fav', 'install'], shown: '', which: '' }));
      // How often this tab saves the settings.
      const set = Storage.prototype.setItem;
      window.saves = 0;
      Storage.prototype.setItem = function setItem(key, value) {
        if (key === 'mp') window.saves += 1;
        return set.call(this, key, value);
      };
    });
    if (untold) await s.page.addInitScript(() => window.addEventListener('storage', (e) => e.stopImmediatePropagation(), true));
    const two = await s.context.newPage();
    two.on('pageerror', (error) => s.errors.push(error.message));
    for (const page of [s.page, two]) {
      await page.goto(`${t.site.url}/`);
      await ready(page);
    }
    return { s, one: s.page, two };
  };

  test('what one tab saves shows in the other, which then does not undo it', async () => {
    const { s, one, two } = await openTabs();
    try {
      assert.equal(await glutenShown(one), true);
      // A canteen's week is open in the first tab, with its dishes.
      await one.locator('.canteen:not([hidden]) .canteen-name').first().click();
      await one.waitForFunction(() => document.querySelector('#week .week-dish') && !document.querySelector('#week .week-dishes.loading'));
      await choose(two, 'hide', 'gluten');
      await choose(two, 'price', 'staff');
      await choose(two, 'theme', 'dark');
      await waitWithoutGluten(one);
      await one.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
      await one.waitForFunction(() => !document.querySelector('#week .week-dishes.loading'));
      assert.equal(await one.locator('#week .week-dish').count(), 0, 'every dish there has gluten');
      assert.equal(await one.getAttribute('#settings [data-setting="hide"] button[value="gluten"]', 'aria-pressed'), 'true');
      assert.equal(await one.evaluate(() => window.saves), 0, 'tabs answer each other');
      // The next change in the first tab keeps the other one's.
      await press(one, '.canteen [data-favourite]');
      const now = await saved(one);
      assert.deepEqual([now.hide, now.price, now.theme, now.fav.length], [['gluten'], 'staff', 'dark', 1]);
      await waitFor(two, () => document.querySelector('.canteen [data-favourite][aria-pressed="true"]'));
      await choose(two, 'hide', 'gluten');
      await waitFor(one, () => document.querySelector('#settings [data-setting="hide"] button[value="gluten"]').getAttribute('aria-pressed') === 'false');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a tab the browser stopped takes over what another saved once it is back in sight', async () => {
    const { s, one, two } = await openTabs({ untold: true });
    try {
      await choose(two, 'hide', 'gluten');
      await two.waitForTimeout(300);
      assert.equal(await glutenShown(one), true);
      await one.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      assert.equal(await glutenShown(one), false);
      await press(one, '.canteen [data-favourite]');
      assert.deepEqual((await saved(one)).hide, ['gluten']);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('cleared in one tab, the settings are gone in the other, and do not come back', async () => {
    const { s, one, two } = await openTabs();
    try {
      await choose(two, 'hide', 'gluten');
      await waitWithoutGluten(one);
      await two.evaluate(() => localStorage.clear());
      await waitFor(one, () => [...document.querySelectorAll('.dish[data-allergens~="gluten"]')].some((d) => d.checkVisibility()));
      assert.equal(await saved(one), null);
      await choose(one, 'price', 'staff');
      const now = await saved(one);
      assert.deepEqual([now.hide, now.price], [[], 'staff']);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('in a sync chain, a change that a tab overwrote before it was told is brought back', async () => {
    const { s, one, two } = await openTabs({ untold: true });
    try {
      await one.click('#open-settings');
      await one.click('[data-open-page="sync"]');
      await one.click('#sync-start');
      await one.waitForSelector('[data-sync-view="on"]:not([hidden])', { timeout: 20000 });
      await two.waitForFunction(() => !document.querySelector('[data-sync-view="on"]').hidden);
      await s.context.route('**/api/sync/**', (r) => r.abort()); // it isn't the server that tells them
      await choose(two, 'hide', 'gluten');
      await choose(one, 'price', 'staff'); // saves that nothing is filtered out
      await waitFor(two, () => {
        const { hide, price } = JSON.parse(localStorage.getItem('mp'));
        return hide[0] === 'gluten' && price === 'staff';
      }, null, { timeout: 3000 });
      assert.equal(await glutenShown(two), false);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('two tabs in a sync chain keep each other\'s changes, and when they were made', async () => {
    const { s, one, two } = await openTabs();
    const other = await launch(t);
    try {
      // The chain made in one tab is the other's, too.
      await one.click('#open-settings');
      await one.click('[data-open-page="sync"]');
      await one.click('#sync-start');
      await one.waitForSelector('[data-sync-view="on"]:not([hidden])', { timeout: 20000 });
      await two.waitForFunction(() => !document.querySelector('[data-sync-view="on"]').hidden);
      const { secret } = await chainIn(one);
      // Another device joins it.
      await other.page.goto(new URL(`/#sync=${secret}`, t.site.url).href);
      await ready(other.page);
      await other.page.click('#sync-join');
      await waitFor(other.page, () => JSON.parse(localStorage.getItem('mp-sync') || 'null')?.rev >= 1);

      const name = await two.$eval('.dish', (dish) => dish.dataset.name);
      await choose(two, 'hide', 'gluten');
      await two.evaluate(() => {
        const details = document.querySelector('.dish details');
        details.querySelector('summary').click();
      });
      await two.waitForSelector('.dish details[open] [data-star]', { state: 'attached' });
      await press(two, '.dish details[open] [data-star]');
      await waitWithoutGluten(one);
      const before = await waitFor(one, (n) => {
        const c = JSON.parse(localStorage.getItem('mp-sync'));
        return Object.values(c.items.star).some(([value]) => value === n) && c;
      }, name);
      await one.waitForTimeout(1100); // the chain counts in seconds
      await press(one, '.canteen [data-favourite]');
      const after = await chainIn(one);
      assert.deepEqual([after.times.hide, after.items.star], [before.times.hide, before.items.star], 'the other tab\'s changes, as if made here and now');
      assert.deepEqual([(await saved(one)).hide, (await saved(one)).star], [['gluten'], [name]]);
      await waitFor(other.page, (n) => {
        const mine = JSON.parse(localStorage.getItem('mp'));
        return mine.hide?.[0] === 'gluten' && mine.star[0] === n && mine.fav.length === 1;
      }, name);
      // At rest: no tab goes on saving.
      await one.waitForTimeout(500);
      const count = () => Promise.all([one, two].map((page) => page.evaluate(() => window.saves)));
      const saves = await count();
      await one.waitForTimeout(1000);
      assert.deepEqual(await count(), saves);

      // Left in one tab, no change in the other joins it again.
      await press(two, '#sync-leave');
      await one.waitForFunction(() => !document.querySelector('[data-sync-view="off"]').hidden);
      await choose(one, 'price', 'staff');
      await one.waitForTimeout(600);
      assert.equal(await chainIn(one), null);
      assert.deepEqual((await saved(one)).hide, ['gluten']);
      assert.deepEqual([...s.errors, ...other.errors], []);
    } finally {
      await s.close();
      await other.close();
    }
  });
});
