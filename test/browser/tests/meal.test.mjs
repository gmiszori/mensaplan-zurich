// The meal today's page opens with (usualMeal in filter.js): dinner once the lunches the
// visitor would see are over. The test site's lunches are 11:00-14:00; one is made to last
// until 16:00 here.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PHONE, inEachBrowser, launch, zurichAt } from './helpers.mjs';

const ready = (page) => page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
const meal = (page) => page.$eval('[data-meal-label]:not([hidden])', (label) => label.dataset.mealLabel);
const known = { 'mp-tips': { days: 5, last: '2000-01-01', done: ['welcome', 'fav', 'install'], shown: '', which: '' } };

inEachBrowser((t) => {
  test('today opens on dinner once the lunches the visitor would see are over', async () => {
    const s = await launch(t, { ...PHONE, serviceWorkers: 'block' });
    try {
      await s.context.clock.setFixedTime(zurichAt('14:30'));
      await s.page.goto(`${t.site.url}/`);
      await ready(s.page);
      assert.equal(await meal(s.page), 'dinner', 'every lunch ended at 14:00');
      // One canteen serves lunch until 16:00: one without a vegan lunch dish.
      const id = await s.page.$$eval('.canteen', (cards) => cards
        .find((card) => card.querySelector('.dishes[data-meal="lunch"] .dish') && !card.querySelector('.dishes[data-meal="lunch"] .dish[data-diet="vegan"]'))?.dataset.id);
      assert.ok(id, 'a canteen without a vegan lunch');
      await s.page.route(`${t.site.url}/`, async (route) => {
        const response = await route.fetch();
        const html = (await response.text()).replace(new RegExp(`(data-id="${id}"[\\s\\S]*?data-for-meal="lunch"> · 11:00–)14:00`), '$116:00');
        await route.fulfill({ response, body: html });
      });
      // Its lunch is still on for those who'd see it; a vegan wouldn't, so for them it's dinner.
      for (const [diet, want] of [[undefined, 'lunch'], ['vegetarian', 'lunch'], ['vegan', 'dinner']]) {
        await s.page.evaluate(([d, k]) => {
          localStorage.setItem('mp', JSON.stringify({ v: 2, ...(d && { diet: d }) }));
          for (const [key, value] of Object.entries(k)) localStorage.setItem(key, JSON.stringify(value));
        }, [diet, known]);
        await s.page.reload();
        await ready(s.page);
        assert.equal(await meal(s.page), want, `diet ${diet}`);
      }
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a page left open goes on to dinner once the lunches are over, unless the visitor picked lunch', async () => {
    const s = await launch(t, { ...PHONE, serviceWorkers: 'block' });
    try {
      const { page } = s;
      const back = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      const openAt = async (clock) => {
        await s.context.clock.setFixedTime(zurichAt(clock));
        await page.goto(`${t.site.url}/`);
        await page.evaluate((k) => { for (const [key, value] of Object.entries(k)) localStorage.setItem(key, JSON.stringify(value)); }, known);
        await page.reload();
        await ready(page);
        assert.equal(await meal(page), 'lunch');
      };
      await openAt('10:00');
      await page.evaluate(() => { window.samePage = true; });
      await s.context.clock.setFixedTime(zurichAt('13:30'));
      await back();
      assert.equal(await meal(page), 'lunch', 'lunch is still on');
      await s.context.clock.setFixedTime(zurichAt('17:45'));
      await page.touchscreen.tap(5, 300); // they are using it: not under their finger
      await back();
      assert.equal(await meal(page), 'lunch');
      await s.context.clock.setFixedTime(zurichAt('17:47'));
      await back();
      assert.equal(await meal(page), 'dinner');
      assert.equal(await page.locator('.dishes[data-meal="lunch"]:not([hidden])').count(), 0);
      assert.equal(await page.evaluate(() => window.samePage), true);

      await openAt('10:00');
      await page.click('#when');
      await page.click('[data-meal-button="lunch"]');
      await page.waitForFunction(() => document.getElementById('when-panel').hidden);
      await s.context.clock.setFixedTime(zurichAt('17:45'));
      await back();
      assert.equal(await meal(page), 'lunch', 'the visitor picked it');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
