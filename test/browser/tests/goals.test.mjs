// What matters to the visitor (goals.js): each canteen's dishes sorted by up to two goals, chosen
// in the settings in their order. Starred dishes stay on top.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inEachBrowser, launch, openSite, waitFor } from './helpers.mjs';

// The order of the first canteen's lunch, by name.
const order = (page) => page.$$eval('.canteen:first-of-type .dishes[data-meal="lunch"] > .dish', (dishes) => dishes.map((d) => d.dataset.name));
const saved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('mp')));
const ready = (page) => page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
const openGoals = async (page) => {
  await page.click('#open-settings');
  await page.click('#settings [data-open-page="goals"]');
};
const pick = (page, goal) => page.click(`#settings [data-setting="goals"] [value="${goal}"]`);
// The goals with their numbers as shown, e.g. { protein: '1' }.
const places = (page) => page.$$eval('#settings [data-setting="goals"] button[aria-pressed="true"]', (rows) => Object.fromEntries(rows.map((row) => [
  row.value, getComputedStyle(row, '::after').content === 'none' ? '' : row.dataset.place])));

// Gives the first canteen's lunch these dishes: [name, price, kcal, protein, salt], without values
// from the third on where the canteen has none. All other dishes lose their values, so only these
// are compared.
const DISHES = [
  ['Soup', 2, 90, 2, 1], ['Unknown', 3], ['Lentils', 7, 406, 21, 1.1], ['Steak', 8.5, 869, 41, 3.4],
  ['Lasagna', 7, 629, 26, 5.1], ['Cordon bleu', 12.5, 938, 33, 5.9], ['Buffet', 2.2, 500, 60, 1],
];
const fill = (page) => page.evaluate((rows) => {
  for (const dish of document.querySelectorAll('.dish')) {
    delete dish.dataset.portion;
    dish.dataset.student = '';
  }
  const list = document.querySelector('.canteen:first-of-type .dishes[data-meal="lunch"]');
  const model = list.querySelector('.dish');
  list.querySelectorAll('.dish').forEach((d) => d.remove());
  rows.forEach(([name, price, kcal, protein, salt], i) => {
    const dish = model.cloneNode(true);
    Object.assign(dish.dataset, { name, nameDe: name, order: i, student: price.toFixed(2) });
    if (kcal) dish.dataset.portion = `${kcal} 20 5 60 10 - ${protein} ${salt}`;
    if (name === 'Buffet') dish.dataset.byWeight = 'true';
    list.append(dish);
  });
}, DISHES);

inEachBrowser((t) => {
  test('dishes are sorted by two goals, small ones behind, those that can\'t be compared last', async () => {
    const s = await openSite(t, undefined, '10:00');
    try {
      const { page } = s;
      await fill(page);
      const menu = DISHES.map(([name]) => name);
      await openGoals(page);
      assert.deepEqual(await places(page), {});

      await pick(page, 'protein');
      assert.deepEqual((await saved(page)).goals, ['protein']);
      assert.deepEqual(await order(page), ['Steak', 'Cordon bleu', 'Lasagna', 'Lentils', 'Soup', 'Unknown', 'Buffet']);
      // Each says why, but for those that can't be compared.
      const values = () => page.$$eval('.canteen:first-of-type .dishes[data-meal="lunch"] > .dish', (dishes) => dishes.map((d) => d.querySelector('.goal-value [lang="en"]')?.textContent ?? ''));
      assert.deepEqual(await values(), ['41 g protein', '33 g protein', '26 g protein', '21 g protein', '2 g protein', '', '']);

      // The price second: of the five compared, the lasagna is cheaper than the cordon bleu by more
      // than it has less protein.
      await pick(page, 'price');
      assert.deepEqual(await places(page), { price: '2', protein: '1' });
      // The numbers stand at the right edge, as the check marks of the other lists do.
      assert.ok(await page.$eval('#settings [data-setting="goals"] [value="price"]', (row) => parseFloat(getComputedStyle(row, '::after').marginLeft)) > 100);
      assert.deepEqual(await order(page), ['Steak', 'Lasagna', 'Cordon bleu', 'Lentils', 'Soup', 'Unknown', 'Buffet']);

      // A third takes the second one's place; fewer and more calories take each other's.
      await pick(page, 'lessEnergy');
      assert.deepEqual((await saved(page)).goals, ['protein', 'lessEnergy']);
      await pick(page, 'moreEnergy');
      assert.deepEqual((await saved(page)).goals, ['protein', 'moreEnergy']);
      // Without the first, the second moves up.
      await pick(page, 'protein');
      assert.deepEqual(await places(page), { moreEnergy: '1' });
      assert.deepEqual((await order(page)).slice(0, 4), ['Cordon bleu', 'Steak', 'Lasagna', 'Lentils']);
      assert.equal((await values())[0], '938 kcal');
      await pick(page, 'moreEnergy');
      await pick(page, 'salt');
      assert.deepEqual((await order(page)).slice(0, 4), ['Lentils', 'Steak', 'Lasagna', 'Cordon bleu']);
      assert.equal((await values())[0], '1.1 g salt');

      // The settings show the goals in their order, not the list's.
      await pick(page, 'price');
      assert.equal(await page.$eval('#settings [data-summary="goals"] [lang="en"]', (el) => el.textContent), 'Low salt, Low price');

      // While nutrition values are hidden, the order stays, without the values.
      const sorted = await order(page);
      await page.evaluate(() => document.querySelector('#settings [data-setting="hideNutrition"]').click());
      assert.equal(await page.locator('.goal-value').count(), 0);
      assert.deepEqual(await order(page), sorted);
      await page.evaluate(() => document.querySelector('#settings [data-setting="hideNutrition"]').click());
      assert.ok(await page.locator('.goal-value').count() > 0);

      // Only the price, which shows anyway: nothing under it. With protein second: the protein.
      await pick(page, 'salt');
      assert.deepEqual(await places(page), { price: '1' });
      assert.equal(await page.locator('.goal-value').count(), 0);
      await pick(page, 'protein');
      assert.equal((await values()).filter((v) => v.endsWith('g protein')).length, 5);
      await pick(page, 'protein');

      // None: the menu's own order.
      await pick(page, 'price');
      assert.deepEqual(await order(page), menu);
      assert.equal(await page.locator('.goal-value').count(), 0);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('"Cheapest first" of an older version goes on as the goal "Low price", starred dishes on top', async () => {
    const s = await openSite(t, undefined, '10:00');
    try {
      const { page } = s;
      const before = await order(page);
      assert.ok(before.length >= 3, `dishes: ${before}`);
      const reloadWith = async (settings) => {
        await page.evaluate((value) => localStorage.setItem('mp', JSON.stringify(value)), settings);
        await page.reload();
        await ready(page);
      };
      // The dearest starred: it stays on top, the others by price (which rises in the menu's order).
      await reloadWith({ v: 2, cheapest: true, star: [before.at(-1)] });
      assert.deepEqual(await order(page), [before.at(-1), ...before.slice(0, -1)]);
      await openGoals(page);
      assert.deepEqual(await places(page), { price: '1' });
      await pick(page, 'price');
      const now = await saved(page);
      assert.deepEqual([now.v, now.goals, now.cheapest], [3, [], undefined]);

      // Goals this version doesn't know, or too many, do no harm.
      for (const goals of [['nonsense', 'price', 'price', 7, null, 'constructor'], 'price', { price: 1 }]) {
        await reloadWith({ v: 3, goals });
        await openGoals(page);
        assert.deepEqual(await places(page), Array.isArray(goals) ? { price: '1' } : {});
      }
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('settings of a version there never was are brought up to date like the oldest', async () => {
    const s = await launch(t);
    try {
      const { page } = s;
      await page.addInitScript(() => localStorage.setItem('mp', JSON.stringify({ v: -1, diet: 'vegan' })));
      await page.goto(`${t.site.url}/`);
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      assert.deepEqual(await page.$$eval('.dish', (dishes) => [...new Set(dishes.filter((d) => d.checkVisibility()).map((d) => d.dataset.diet))]), ['vegan']);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('in a sync chain, goals chosen on one device win over another\'s old "Cheapest first"', async () => {
    const a = await launch(t);
    const b = await launch(t);
    try {
      await a.page.goto(`${t.site.url}/`);
      await ready(a.page);
      await a.page.evaluate(() => {
        document.querySelector('dialog[open]')?.close();
        document.getElementById('open-settings').click();
        document.querySelector('[data-open-page="sync"]').click();
        document.getElementById('sync-start').click();
      });
      await waitFor(a.page, () => JSON.parse(localStorage.getItem('mp-sync') || 'null')?.rev >= 1, null, { timeout: 20000 });
      const { secret } = await a.page.evaluate(() => JSON.parse(localStorage.getItem('mp-sync')));
      await b.page.goto(new URL(`/#sync=${secret}`, t.site.url).href);
      await ready(b.page);
      await b.page.click('#sync-join');
      await waitFor(b.page, () => JSON.parse(localStorage.getItem('mp-sync') || 'null')?.rev >= 1);

      // B, as an older version left it, with "Cheapest first" on; away while A picks a goal.
      await b.page.goto('about:blank');
      await a.page.evaluate(() => document.querySelector('#settings [data-setting="goals"] [value="protein"]').click());
      await waitFor(a.page, () => JSON.parse(localStorage.getItem('mp-sync')).rev >= 2);
      await b.page.addInitScript(() => {
        if (!location.href.startsWith('http') || sessionStorage.getItem('older')) return;
        sessionStorage.setItem('older', '1');
        const { goals, ...settings } = JSON.parse(localStorage.getItem('mp') || '{}');
        localStorage.setItem('mp', JSON.stringify({ ...settings, v: 2, cheapest: true }));
        const chain = JSON.parse(localStorage.getItem('mp-sync'));
        delete chain.base.goals;
        delete chain.times.goals;
        chain.base.cheapest = true;
        chain.times.cheapest = 1000;
        localStorage.setItem('mp-sync', JSON.stringify(chain));
      });
      await b.page.goto(`${t.site.url}/`);
      const goals = (s) => s.page.evaluate(() => JSON.parse(localStorage.getItem('mp')).goals);
      await waitFor(b.page, () => JSON.parse(localStorage.getItem('mp')).goals?.[0] === 'protein', null, { timeout: 15000 });
      await a.page.waitForTimeout(1000);
      assert.deepEqual([await goals(a), await goals(b)], [['protein'], ['protein']]);
      assert.deepEqual([...a.errors, ...b.errors], []);
    } finally {
      await a.close();
      await b.close();
    }
  });
});
