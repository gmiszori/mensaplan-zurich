// A canteen's week (week.js): each day's dishes, one line each, from the days' pages, also
// offline; a dish tapped opens on its day.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inEachBrowser, openSite, switchTo, waitFor } from './helpers.mjs';

const loaded = (page) => page.waitForFunction(() => document.getElementById('week').open && !document.querySelector('#week .week-dishes.loading'));
const weekLines = (page) => page.$$eval('#week .week-day', (days) => days.map((d) => ({
  day: d.dataset.day,
  dishes: [...d.querySelectorAll('.week-dish .name-text')].map((n) => n.querySelector('[lang="en"]')?.textContent ?? n.textContent),
  note: d.querySelector('.week-note')?.innerText ?? '',
  hours: d.querySelector('.week-hours')?.textContent ?? '',
})));
const shift = (date, days) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const mondayOf = (date) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

inEachBrowser((t) => {
  test("a canteen's week shows each day's dishes, also offline, and a dish opens on its day", async () => {
    const s = await openSite(t, undefined, '10:00'); // lunch shown
    try {
      const { page } = s;
      // The test site: five days from today, and this week's days before, each canteen with
      // three dishes for lunch.
      const card = page.locator('.canteen:not([hidden])').first();
      const id = await card.getAttribute('data-id');
      const thisWeek = s.days.filter((day) => mondayOf(day) === mondayOf(s.days[0]));
      const passed = [];
      for (let day = mondayOf(s.days[0]); day < s.days[0]; day = shift(day, 1)) passed.push(day);
      // Offline, the days come from the copies the worker saved, those that have passed too.
      await s.context.setOffline(true);
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await card.locator('.canteen-name').click();
      await loaded(page);
      let lines = await weekLines(page);
      assert.deepEqual(lines.map((l) => l.day), [...passed, ...thisWeek]);
      assert.deepEqual(lines.map((l) => l.dishes.length), lines.map(() => 3));
      await page.click('#close-week');
      await page.waitForFunction(() => !document.getElementById('week').open);
      await s.context.setOffline(false);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));

      // Online too; the days that have passed are greyed, their dishes not to be tapped.
      await card.locator('.canteen-name').click();
      await loaded(page);
      lines = await weekLines(page);
      assert.deepEqual(lines.map((l) => l.day), [...passed, ...thisWeek]);
      for (const l of lines) {
        const n = Math.round((Date.parse(l.day) - Date.parse(s.days[0])) / 86400000) + 1;
        assert.deepEqual(l.dishes, [1, 2, 3].map((i) => `${id} lunch ${i}, day ${n}`), l.day);
        assert.equal(l.hours, '11:00–14:00', l.day);
      }
      // Where it is: its address, which opens it on a map.
      const address = await card.getAttribute('data-address');
      assert.ok(address);
      assert.equal(await page.textContent('#week-address'), address);
      assert.match(await page.getAttribute('#week-address', 'href'), /^https:\/\/www\.google\.com\/maps\/search\//);
      assert.equal(await page.locator('#week .week-day.past').count(), passed.length);
      assert.equal(await page.locator('#week .week-day.past button').count(), 0);
      // The weeks after, as far as there are menus; the dinners.
      const nextWeek = s.days.filter((day) => mondayOf(day) !== mondayOf(s.days[0]));
      assert.equal(await page.isDisabled('#week [data-week-step="-1"]'), true);
      assert.equal(await page.isDisabled('#week [data-week-step="1"]'), nextWeek.length === 0);
      if (nextWeek.length) {
        await page.click('#week [data-week-step="1"]');
        await loaded(page);
        assert.deepEqual((await weekLines(page)).map((l) => l.day), nextWeek);
        await page.click('#week [data-week-step="-1"]');
        await loaded(page);
      }
      await page.click('#week [data-week-meal="dinner"]');
      await loaded(page);
      assert.equal((await weekLines(page))[0].dishes.length, 2);
      await page.click('#week [data-week-meal="lunch"]');
      await loaded(page);

      lines = await weekLines(page);

      // The last day's second dish: its day, with it open.
      const last = lines.at(-1);
      await page.locator('#week .week-day').last().locator('.week-dish').nth(1).click();
      await waitFor(page, (day) => document.body.dataset.date === day && document.querySelector('.dish details[open]'), last.day);
      assert.equal(await page.locator('.dish details[open] .name-text').first().innerText(), last.dishes[1]);
      await page.waitForFunction(() => !document.getElementById('week').open); // after its animation
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  // The fifth canteen serves only on the last day, so today it is listed under "No lunch".
  test('the name of a canteen that serves nothing opens its week too, not a map', async () => {
    const s = await openSite(t, undefined, '10:00'); // lunch shown
    try {
      const { page } = s;
      const line = page.locator('#not-serving li:not([hidden])').first();
      const [name, address] = [await line.getAttribute('data-name'), await line.getAttribute('data-address')];
      assert.equal(await page.locator('#not-serving a').count(), 0, 'a link out of the site');
      await line.locator('.canteen-name').click();
      await loaded(page);
      assert.equal(await page.textContent('#week-title'), name);
      assert.equal(await page.textContent('#week-address'), address);
      assert.match(await page.getAttribute('#week-address', 'href'), /^https:\/\/www\.google\.com\/maps\/search\//);
      const today = (await weekLines(page)).find((l) => l.day === s.days[0]);
      assert.deepEqual(today.dishes, []);
      assert.equal(today.note, 'No lunch');
      assert.equal(s.context.pages().length, 1, 'another page opened');
      await page.click('#close-week');
      await page.waitForFunction(() => !document.getElementById('week').open);

      // Also after a switch, which replaces the list.
      await switchTo(page, s.days[1]);
      await page.locator('#not-serving li:not([hidden]) .canteen-name').first().click();
      await loaded(page);
      assert.equal(await page.textContent('#week-title'), name);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  // The sixth canteen serves only on the last day's weekday (last week it did, this time it doesn't).
  test('the week leaves out the days the canteen never serves on, but not one it misses', async () => {
    const s = await openSite(t, undefined, '10:00'); // lunch shown
    try {
      const { page } = s;
      const last = s.days.at(-1);
      await switchTo(page, last);
      const line = page.locator('#not-serving li:not([hidden])');
      assert.equal(await line.count(), 1);
      await line.locator('.canteen-name').click();
      await loaded(page);
      const text = (date, options) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options }).format(new Date(`${date}T12:00:00Z`));
      const range = text(last, { weekday: 'short', day: 'numeric', month: 'long' });
      for (const [meal, note] of [['lunch', 'No lunch'], ['dinner', 'No dinner']]) {
        await page.click(`#week [data-week-meal="${meal}"]`);
        await waitFor(page, (want) => document.querySelector('#week .week-range').innerText === want, range);
        assert.deepEqual(await weekLines(page), [{ day: last, dishes: [], note, hours: '' }]);
      }
      await page.click('#close-week');
      await page.waitForFunction(() => !document.getElementById('week').open);

      // One that serves the meal on no day at all: said once, not for each day.
      await page.evaluate(() => {
        const card = document.querySelector('.canteen:not([hidden])');
        card.dataset.id = 'never-open'; // on no other day's page
        for (const dish of card.querySelectorAll('.dish')) dish.remove();
      });
      await page.locator('.canteen:not([hidden]) .canteen-name').first().click();
      await page.waitForSelector('#week .week-none');
      assert.equal(await page.locator('#week .week-day').count(), 0);
      assert.equal(await page.locator('#week .week-days').innerText(), 'No lunch');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test("the week leaves out the dishes the filters hide, and counts those of the diet, not of the allergens", async () => {
    const s = await openSite(t, undefined, '10:00'); // lunch shown
    try {
      const { page } = s;
      await page.evaluate(() => {
        const settings = JSON.parse(localStorage.getItem('mp') || '{}');
        localStorage.setItem('mp', JSON.stringify({ ...settings, v: 2, diet: 'vegan' }));
      });
      await page.reload();
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      const card = page.locator('.canteen:not([hidden])').first();
      await card.locator('.canteen-name').click();
      await loaded(page);
      const [first] = await weekLines(page);
      // Of each canteen's three dishes, at most two are vegan here (diets go round by dish).
      assert.ok(first.dishes.length < 3);
      assert.match(first.note, new RegExp(`^\\+${3 - first.dishes.length} hidden by your filters$`));
      const diets = await page.$$eval('#week .week-day:first-child .week-dish', (b) => b.map((x) => x.dataset.diet));
      assert.ok(diets.every((d) => d === 'vegan'), diets.join());
      // Hidden allergens too: every dish here has gluten. They aren't counted: no note.
      await page.click('#close-week');
      await page.waitForFunction(() => !document.getElementById('week').open);
      await page.evaluate(() => {
        const settings = JSON.parse(localStorage.getItem('mp'));
        localStorage.setItem('mp', JSON.stringify({ ...settings, diet: '', hide: ['gluten'] }));
      });
      await page.reload();
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      await page.locator('#canteens .canteen .canteen-name').first().evaluate((b) => b.click());
      await loaded(page);
      for (const l of await weekLines(page)) {
        assert.deepEqual(l.dishes, [], l.day);
        assert.equal(l.note, '', l.day);
      }
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a dish that a search hides opens from the week, which ends the search', async () => {
    const s = await openSite(t, undefined, '10:00'); // lunch shown
    try {
      const { page } = s;
      await page.evaluate(() => localStorage.setItem('mp', JSON.stringify({ v: 2, search: true })));
      await page.reload();
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      await page.fill('#search', 'lunch1');
      await page.locator('.canteen:not([hidden]) .canteen-name').first().click();
      await loaded(page);
      const dish = page.locator(`#week .week-day[data-day="${s.days[0]}"] button.week-dish`).nth(1);
      const name = await dish.locator('.name-text').innerText();
      await dish.click();
      await page.waitForSelector('.dish details[open]');
      assert.equal(await page.locator('.dish details[open] .name-text').innerText(), name);
      assert.equal(await page.inputValue('#search'), '');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  // On a Monday no day has passed yet.
  test('the week opens at today, with its title in place and the days before above', async () => {
    const s = await openSite(t, { viewport: { width: 390, height: 600 }, isMobile: true, hasTouch: true }, '10:00');
    try {
      const { page } = s;
      const passed = mondayOf(s.days[0]) < s.days[0];
      await page.locator('.canteen:not([hidden]) .canteen-name').first().click();
      await loaded(page);
      await page.waitForTimeout(500); // it slides in
      const at = await page.evaluate((today) => {
        const box = (selector) => document.querySelector(selector).getBoundingClientRect();
        const sheet = document.getElementById('week');
        return { day: box(`#week .week-day[data-day="${today}"]`), head: box('#week .week-top'), sheet: box('#week'),
          scrolled: sheet.scrollTop, end: sheet.scrollHeight - sheet.clientHeight };
      }, s.days[0]);
      assert.equal(at.scrolled > 0, passed);
      assert.ok(Math.abs(at.head.top - at.sheet.top) <= 2, `the title is at ${at.head.top}, its window at ${at.sheet.top}`);
      assert.ok(Math.abs(at.day.top - at.head.bottom) <= 2 || at.scrolled >= at.end - 1, `today is at ${at.day.top}, below ${at.head.bottom}`);
      assert.ok(at.day.top >= at.head.bottom - 2 && at.day.top < 600, `today is at ${at.day.top}`);
      await page.click('#close-week');
      await page.waitForFunction(() => !document.getElementById('week').open);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
