// The order of the canteens (rankCards in motion.js): favourites first; today, those open
// before those closed; then the ones the visitor usually looks at on this weekday (habits.js), as
// the page opened; then the catalog's order.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inEachBrowser, launch, switchTo, zurichAt } from './helpers.mjs';

const ready = (page) => page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
const order = (page) => page.$$eval('#canteens .canteen:not([hidden])', (cards) => cards.map((c) => c.dataset.id));
const store = (page, items) => page.addInitScript((i) => {
  if (sessionStorage.getItem('seeded')) return;
  sessionStorage.setItem('seeded', '1');
  for (const [key, value] of Object.entries(i)) localStorage.setItem(key, JSON.stringify(value));
}, items);
// The day offset days from today in Zurich, counted in calendar days: 24-hour steps would land
// on another day around the switches to and from summer time, late in the evening.
const day = (offset) => {
  const date = new Date(`${new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(new Date())}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
};
const weekday = (date) => ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(`${date}T12:00:00Z`).getUTCDay()];
const habits = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('mp-habits')));
const near = (got, want) => assert.ok(Math.abs(got - want) < 0.001, `${got} instead of ${want}`);
// openDish opens a dish of a canteen and closes it again, each time once the animation is over.
async function openDish(page, id, nth = 0) {
  const summary = page.locator(`.canteen[data-id="${id}"] .dishes:not([hidden]) > .dish:not([hidden]) summary`).nth(nth);
  for (const open of [true, false]) {
    await summary.click();
    await page.waitForFunction((o) => Boolean(document.querySelector('.dish details[open]')) === o, open);
    await page.waitForTimeout(700);
  }
}
// No tips: they aren't what is tested here.
const known = { mp: { v: 2 }, 'mp-tips': { days: 5, last: '2000-01-01', done: ['welcome', 'fav', 'install'], shown: '', which: '' } };

inEachBrowser((t) => {
  test('the canteens usually looked at on a weekday come first on that weekday', async () => {
    const s = await launch(t);
    await s.context.clock.setFixedTime(zurichAt('10:00')); // lunch shown, every canteen closed
    try {
      await s.page.goto(`${t.site.url}/`);
      await ready(s.page);
      const [first, second, third] = await order(s.page);
      const [today, tomorrow] = [weekday(day(0)), weekday(day(1))];
      const points = (p) => ({ days: 2, last: day(-7), points: p });
      await store(s.page, { ...known, 'mp-habits': { v: 1, at: day(0), today: {}, canteens: {
        [third]: points({ [`${today}-lunch`]: 2 }),
        [second]: points({ [`${tomorrow}-lunch`]: 3 }),
      } } });
      await s.page.reload();
      await ready(s.page);
      assert.deepEqual((await order(s.page)).slice(0, 3), [third, second, first], 'today');
      await switchTo(s.page, day(1));
      assert.deepEqual((await order(s.page)).slice(0, 3), [second, third, first], 'tomorrow');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a canteen counts once a day, a little more for more dishes, and from the second day on', async () => {
    const s = await launch(t);
    await s.context.clock.setFixedTime(zurichAt('10:00'));
    try {
      await s.page.goto(`${t.site.url}/`);
      await ready(s.page);
      const [first, second, third] = await order(s.page);
      const key = `${weekday(day(0))}-lunch`;
      await store(s.page, known);
      await s.page.reload();
      await ready(s.page);
      await openDish(s.page, third);
      await openDish(s.page, third);
      near((await habits(s.page)).canteens[third].points[key], 1.2); // two canteens above it
      await openDish(s.page, third, 1);
      const saved = await habits(s.page);
      near(saved.canteens[third].points[key], 1.32);
      assert.equal(saved.canteens[third].days, 1);
      assert.deepEqual((await order(s.page)).slice(0, 3), [first, second, third], 'not while the page is open');
      await s.page.reload();
      await ready(s.page);
      assert.deepEqual((await order(s.page)).slice(0, 3), [first, second, third], 'a single day may be curiosity');
      // A dish of tomorrow's menu counts half, for tomorrow's weekday.
      await switchTo(s.page, day(1));
      await openDish(s.page, second);
      near((await habits(s.page)).canteens[second].points[`${weekday(day(1))}-lunch`], 0.55);
      // The next day it is opened again: now it comes first.
      await s.context.clock.setFixedTime(new Date(zurichAt('10:00').getTime() + 86400000));
      await s.page.goto(`${t.site.url}/?day=${day(1)}`);
      await ready(s.page);
      await openDish(s.page, third);
      assert.equal((await habits(s.page)).canteens[third].days, 2);
      await s.page.reload();
      await ready(s.page);
      assert.equal((await order(s.page))[0], third);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('older points count less, halving every 30 days, and the counts of version 2.0 are kept', async () => {
    const s = await launch(t);
    await s.context.clock.setFixedTime(zurichAt('10:00'));
    try {
      await s.page.goto(`${t.site.url}/`);
      await ready(s.page);
      const [first, second, third] = await order(s.page);
      await store(s.page, { ...known, 'mp-opens': { at: day(-60), counts: { [third]: 9, [second]: 1 } } });
      await s.page.reload();
      await ready(s.page);
      assert.deepEqual((await order(s.page)).slice(0, 3), [third, second, first]);
      await openDish(s.page, first);
      const saved = await habits(s.page);
      assert.equal(saved.at, day(0));
      near(saved.canteens[third].points.any, 2.25 / 4); // 2.25 of at most 3, a quarter of it left
      assert.equal(await s.page.evaluate(() => localStorage.getItem('mp-opens')), null);
      // Unreadable points don't break the page.
      await s.page.evaluate(() => localStorage.setItem('mp-habits', '{"canteens":{"x":null}}'));
      await s.page.reload();
      await ready(s.page);
      assert.deepEqual((await order(s.page)).slice(0, 3), [first, second, third]);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('today, open canteens come before closed ones, but after favourites', async () => {
    const s = await launch(t);
    await s.context.clock.setFixedTime(zurichAt('10:00'));
    try {
      await s.page.goto(`${t.site.url}/`);
      await ready(s.page);
      const [first, second, third] = await order(s.page);
      // The third canteen opens early, at 9:00: at 10:00 it is the only one open.
      await s.page.route(`${t.site.url}/`, async (route) => {
        const response = await route.fetch();
        const html = (await response.text()).replace(new RegExp(`(data-id="${third}"[^>]*data-hours=")[^"]*`), '$109:00-14:00');
        await route.fulfill({ response, body: html });
      });
      await store(s.page, { ...known, mp: { v: 2, fav: [second] } });
      await s.page.context().clearCookies();
      await s.page.evaluate(async () => {
        for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
      });
      await s.page.reload();
      await ready(s.page);
      assert.equal(await s.page.locator(`.canteen[data-id="${third}"] [data-status]`).getAttribute('class'), 'status open');
      assert.deepEqual((await order(s.page)).slice(0, 3), [second, third, first]);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
