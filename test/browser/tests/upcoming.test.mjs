// Searching the coming days (upcoming.js): below the day's own matches, those of the coming days,
// with the same filters, also offline; one tapped opens on its day.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inEachBrowser, openSite, zurichAt } from './helpers.mjs';

// The test site: five days from today (day 1 is today), four canteens, each with three dishes
// for lunch and two for dinner, named "<canteen> lunch 2, day 3".
const rows = (page) => page.$$eval('#upcoming:not([hidden]) .upcoming-dish', (buttons) => buttons.map((b) => ({
  day: b.dataset.day,
  meal: b.dataset.meal,
  diet: b.dataset.diet,
  name: b.querySelector('.name-text').textContent,
  where: b.querySelector('.upcoming-where').innerText,
})));
const search = async (page, query) => {
  await page.fill('#search', query);
  await page.waitForTimeout(400); // the list waits for typing to pause
};
const cardDishes = (page) => page.$$eval('.canteen:not([hidden]) .dishes:not([hidden]) > .dish:not([hidden]) .name-text', (names) => names.map((n) => n.textContent));
const withSearch = async (page, settings = {}) => {
  await page.evaluate((s) => localStorage.setItem('mp', JSON.stringify({ v: 2, search: true, ...s })), settings);
  await page.reload();
  await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
};

inEachBrowser((t) => {
  test('a search lists the coming days below the day, also offline, and one opens on its day', async () => {
    const s = await openSite(t, undefined, '10:00'); // lunch shown
    try {
      const { page } = s;
      await withSearch(page);
      const id = await page.locator('.canteen:not([hidden])').first().getAttribute('data-id');
      const name = await page.locator('.canteen:not([hidden])').first().getAttribute('data-name');
      await search(page, `${id} lunch 1, day`);
      assert.deepEqual(await cardDishes(page), [`${id} lunch 1, day 1`], 'today, in its canteen');
      let found = await rows(page);
      assert.deepEqual(found.map((r) => r.name), [2, 3, 4, 5].map((n) => `${id} lunch 1, day ${n}`));
      assert.deepEqual(found.map((r) => r.day), s.days.slice(1, 5));
      assert.ok(found.every((r) => r.meal === 'lunch' && r.where === `${name} · Lunch`), JSON.stringify(found));
      assert.equal(await page.locator('#upcoming h2').innerText(), 'Coming days');

      // Offline, from the days the worker saved.
      await s.context.setOffline(true);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await search(page, `${id} lunch 2, day`);
      found = await rows(page);
      assert.deepEqual(found.map((r) => r.name), [2, 3, 4, 5].map((n) => `${id} lunch 2, day ${n}`));
      await s.context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));

      // Today's dinner, while lunch shows: nothing above, today first below.
      await search(page, `${id} dinner 1, day`);
      assert.deepEqual(await cardDishes(page), []);
      found = await rows(page);
      assert.deepEqual(found.map((r) => r.name), [1, 2, 3, 4, 5].map((n) => `${id} dinner 1, day ${n}`));
      assert.equal(await page.locator('#upcoming .upcoming-date').first().innerText(), 'TODAY');

      // Tapped: its day and meal, with it open.
      await page.locator('#upcoming .upcoming-dish').nth(2).click();
      await page.waitForFunction((day) => document.body.dataset.date === day && document.querySelector('.dish details[open]'), s.days[2]);
      assert.equal(await page.locator('.dish details[open] .name-text').innerText(), `${id} dinner 1, day 3`);
      assert.equal(await page.getAttribute('[data-meal-button="dinner"]', 'aria-pressed'), 'true');
      // From that day on, the list leaves out that day's dinner, which shows above.
      await page.waitForTimeout(400);
      found = await rows(page);
      assert.deepEqual(found.map((r) => r.name), [1, 2, 4, 5].map((n) => `${id} dinner 1, day ${n}`));
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('the coming days follow the filters, and show at most 30', async () => {
    const s = await openSite(t, undefined, '10:00'); // lunch shown
    try {
      const { page } = s;
      await withSearch(page);
      await search(page, 'lunch 2, day');
      assert.equal((await rows(page)).length, 4 * 4, 'four days, four canteens');
      // Vegan only: the one canteen whose second lunch is vegan.
      await withSearch(page, { diet: 'vegan' });
      await search(page, 'lunch 2, day');
      const found = await rows(page);
      assert.equal(found.length, 4);
      assert.ok(found.every((r) => r.diet === 'vegan'));
      // Gluten hidden: every dish has it, so nothing anywhere.
      await withSearch(page, { hide: ['gluten'] });
      await search(page, 'lunch 2, day');
      assert.equal(await page.locator('#upcoming').isHidden(), true);
      // Matching everything: the first 30, and how many more.
      await withSearch(page);
      await search(page, 'day');
      assert.equal((await rows(page)).length, 30);
      const more = 4 * 5 * 5 - 4 * 3 - 30; // all dishes, less today's lunch above
      assert.equal(await page.locator('#upcoming .upcoming-more [lang="en"]').innerText(), `+${more} more. Type more to narrow it down.`);
      // No search, no list.
      await search(page, '');
      assert.equal(await page.locator('#upcoming').isHidden(), true);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('the starred dishes say when they are next on the menu, and where', async () => {
    const s = await openSite(t, undefined, '10:00'); // lunch shown
    try {
      const { page } = s;
      const card = page.locator('.canteen:not([hidden])').first();
      const id = await card.getAttribute('data-id');
      const name = await card.getAttribute('data-name');
      await page.evaluate((stars) => localStorage.setItem('mp', JSON.stringify({ v: 2, star: stars })),
        [`${id} lunch 1, day 1`, `${id} DINNER 2,  day 3`, 'Something never served']);
      await s.context.clock.setFixedTime(zurichAt('10:00')); // before lunch
      await page.reload();
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      await page.click('#open-settings');
      await page.click('#settings [data-open-page="star"]');
      await page.waitForFunction(() => document.querySelectorAll('#settings [data-setting="star"] .star-next').length === 3);
      const lines = await page.$$eval('#settings [data-setting="star"] button', (rows) => rows.map((r) => r.querySelector('.star-next').innerText));
      // Written by the browser, as not every version puts a comma after the weekday.
      const short = (day) => page.evaluate((d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(`${d}T12:00:00Z`)), day);
      const date = await short(s.days[2]);
      assert.deepEqual(lines, [`Next: Today · ${name}`, `Next: ${date} · ${name}`, 'Not on the menus of the coming days']);

      // After lunch (until 14:00 on the test site), today's lunch is over: next is tomorrow's.
      // Today's dinner (until 23:59) is still to come.
      await page.evaluate((stars) => localStorage.setItem('mp', JSON.stringify({ v: 2, star: stars })), [`${id} lunch 1, day 1`, `${id} lunch 1, day 2`, `${id} dinner 1, day 1`]);
      await s.context.clock.setFixedTime(zurichAt('14:30'));
      await page.reload();
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      await page.click('#open-settings');
      await page.click('#settings [data-open-page="star"]');
      await page.waitForFunction(() => document.querySelectorAll('#settings [data-setting="star"] .star-next').length === 3);
      const after = await page.$$eval('#settings [data-setting="star"] button', (rows) => rows.map((r) => r.querySelector('.star-next').innerText));
      const tomorrow = await short(s.days[1]);
      assert.deepEqual(after, ['Not on the menus of the coming days', `Next: ${tomorrow} · ${name}`, `Next: Today · ${name}`]);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a search takes its words in any order, with the diet, and "ue" for "ü"', async () => {
    const s = await openSite(t, undefined, '10:00'); // lunch shown
    try {
      const { page } = s;
      await page.route(`${t.site.url}/`, async (route) => {
        const response = await route.fetch();
        await route.fulfill({ response, body: (await response.text()).replaceAll('With a side of test data', 'With Gemüse from Zürich') });
      });
      await page.evaluate(async () => { for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister(); });
      await withSearch(page);
      const all = (await cardDishes(page)).length;
      const diets = () => page.$$eval('.canteen:not([hidden]) .dishes:not([hidden]) > .dish:not([hidden])', (d) => [...new Set(d.map((x) => x.dataset.diet))].sort());
      for (const query of ['Gemüse', 'gemuese', 'gemuse', 'zuerich gemüse', 'GEMUESE  lunch']) {
        await search(page, query);
        assert.equal((await cardDishes(page)).length, all, query);
      }
      await search(page, 'gemuese vegan');
      assert.deepEqual(await diets(), ['vegan']);
      await search(page, 'vegetarisch lunch');
      assert.deepEqual(await diets(), ['vegan', 'vegetarian']);
      await search(page, 'vegan nothing');
      assert.equal((await cardDishes(page)).length, 0);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a search and a filter from far down go to the first match, and Enter ends typing', async () => {
    const s = await openSite(t, undefined, '10:00'); // lunch shown
    try {
      const { page } = s;
      await withSearch(page);
      const down = () => page.evaluate(() => { window.scrollTo(0, 99999); return scrollY; });
      assert.ok(await down() > 200);
      await page.focus('#search');
      await page.keyboard.type('lunch');
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => scrollY), 0);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'search');
      await page.keyboard.press('Enter');
      assert.notEqual(await page.evaluate(() => document.activeElement.id), 'search');
      assert.equal(await page.inputValue('#search'), 'lunch');
      await search(page, '');
      assert.ok(await down() > 200);
      await page.click('#open-settings');
      await page.click('[data-setting="diet"] button[value="vegetarian"]');
      assert.equal(await page.evaluate(() => scrollY), 0);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
