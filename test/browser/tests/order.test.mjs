// The order of the canteens (rankCards in motion.js): favourites first; today, those open
// before those closed; then the ones whose dishes were opened most in this browser, as the page
// opened; then the catalog's order.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inEachBrowser, launch, zurichAt } from './helpers.mjs';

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
// openDish opens a dish of a canteen and closes it again, each time once the animation is over.
async function openDish(page, id) {
  const summary = page.locator(`.canteen[data-id="${id}"] .dishes:not([hidden]) > .dish:not([hidden]) summary`).first();
  for (const open of [true, false]) {
    await summary.click();
    await page.waitForFunction((o) => Boolean(document.querySelector('.dish details[open]')) === o, open);
    await page.waitForTimeout(700);
  }
}
// No tips: they aren't what is tested here.
const known = { mp: { v: 2 }, 'mp-tips': { days: 5, last: '2000-01-01', done: ['welcome', 'fav', 'install'], shown: '', which: '' } };

inEachBrowser((t) => {
  test('the canteens whose dishes were opened most come first, from the next visit on', async () => {
    const s = await launch(t);
    await s.context.clock.setFixedTime(zurichAt('10:00')); // lunch shown, every canteen closed
    try {
      await s.page.goto(`${t.site.url}/`);
      await ready(s.page);
      const before = await order(s.page);
      assert.ok(before.length >= 3, 'enough canteens to sort');
      const [first, second, third] = before;
      await store(s.page, { ...known, 'mp-opens': { at: day(0), counts: { [third]: 3, [second]: 1 } } });
      await s.page.reload();
      await ready(s.page);
      assert.deepEqual((await order(s.page)).slice(0, 3), [third, second, first]);
      // Opening a dish counts, but moves nothing until the next visit.
      await openDish(s.page, first);
      await openDish(s.page, first);
      const counts = (await s.page.evaluate(() => JSON.parse(localStorage.getItem('mp-opens')))).counts;
      assert.equal(counts[first], 2, 'two opens; closing doesn\'t count');
      assert.deepEqual((await order(s.page)).slice(0, 3), [third, second, first], 'not while the page is open');
      await s.page.reload();
      await ready(s.page);
      assert.deepEqual((await order(s.page)).slice(0, 3), [third, first, second]);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('older opens count less, halving every 30 days', async () => {
    const s = await launch(t);
    await s.context.clock.setFixedTime(zurichAt('10:00'));
    try {
      await s.page.goto(`${t.site.url}/`);
      await ready(s.page);
      const [first, second] = await order(s.page);
      // 60 days ago, 8 opens are 2 now: fewer than the 3 of today.
      await store(s.page, { ...known, 'mp-opens': { at: day(-60), counts: { [first]: 8 } } });
      await s.page.reload();
      await ready(s.page);
      for (let i = 0; i < 3; i++) await openDish(s.page, second);
      const saved = await s.page.evaluate(() => JSON.parse(localStorage.getItem('mp-opens')));
      assert.equal(saved.at, day(0));
      assert.ok(Math.abs(saved.counts[first] - 2) < 0.01, `${saved.counts[first]} left of 8`);
      await s.page.reload();
      await ready(s.page);
      assert.deepEqual((await order(s.page)).slice(0, 2), [second, first]);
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
