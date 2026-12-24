// The open / closed label of each canteen today (status.js). The test site's canteens are open
// 11:00-14:00 and 17:00-23:59.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PHONE, inEachBrowser, launch, zurichAt } from './helpers.mjs';

const zurichToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(new Date());

inEachBrowser((t) => {
  test('the label says when a canteen opens, how long it stays open, and turns amber before it closes', async () => {
    const s = await launch(t);
    try {
      for (const [clock, text, className] of [
        ['09:30', 'Opens 11:00', 'status closed'],
        ['10:20', 'Opens in 40 min', 'status closed'],
        ['12:00', 'Open · 2h 00', 'status open'],
        ['13:50', 'Open · 10 min', 'status open soon'],
        ['15:00', 'Dinner 17:00', 'status closed'],
        ['16:45', 'Dinner in 15 min', 'status closed'],
      ]) {
        await s.context.clock.setFixedTime(zurichAt(clock));
        await s.page.goto(`${t.site.url}/`);
        const label = s.page.locator('.canteen [data-status]').first();
        await label.waitFor();
        assert.equal(await label.innerText(), text, clock);
        assert.equal(await label.getAttribute('class'), className, clock);
      }
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test("the label changes with the clock's minute, and at once when the page is back in sight", async () => {
    const s = await launch(t);
    try {
      const { page } = s;
      // Three seconds before 13:59, with the clock running; lunch ends at 14:00.
      await page.clock.install({ time: new Date(zurichAt('13:59').getTime() - 3000) });
      await page.goto(`${t.site.url}/`);
      const label = page.locator('.canteen [data-status]').first();
      const shows = (text) => page.waitForFunction((want) => document.querySelector('.canteen [data-status]').innerText === want, text, { timeout: 8000 });
      await label.waitFor();
      await shows('Open · 1 min'); // without a minute on the page
      await page.clock.fastForward(60000);
      await shows('Dinner 17:00');
      assert.equal(await label.getAttribute('class'), 'status closed');
      // Out of sight, the timers may have stopped.
      await page.clock.setFixedTime(zurichAt('16:45'));
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      assert.equal(await label.innerText(), 'Dinner in 15 min');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('once closed for the day, the label says when the canteen opens on a later day', async () => {
    // The test site's canteens serve dinner until 23:59: the first one is made to serve lunch
    // only, and its next opening is set, as the server would.
    const s = await launch(t, { ...PHONE, serviceWorkers: 'block' });
    try {
      const today = zurichToday();
      const later = (days) => new Date(Date.parse(today) + days * 86400000);
      // Days as the browser writes them (WebKit's German differs from Chrome's a little).
      await s.page.goto('about:blank');
      const weekday = (lang, date, options = {}) => s.page.evaluate(([l, d, o]) => new Intl.DateTimeFormat(l === 'de' ? 'de-CH' : 'en-GB', { timeZone: 'UTC', weekday: 'short', ...o }).format(new Date(d)),
        [lang, date.toISOString(), options]);
      const iso = (date) => date.toISOString().slice(0, 10);
      const [tomorrow, inFive, inTen] = [later(1), later(5), later(10)];
      const date = { day: 'numeric', month: 'short' };
      for (const [next, en, de] of [
        // Tomorrow too by its weekday: shorter than "tomorrow".
        [`${iso(tomorrow)} 11:15`, `Opens ${await weekday('en', tomorrow)} 11:15`, `Öffnet ${await weekday('de', tomorrow)} 11:15`],
        [`${iso(inFive)} 11:30`, `Opens ${await weekday('en', inFive)} 11:30`, `Öffnet ${await weekday('de', inFive)} 11:30`],
        // A week or more ahead, with its date.
        [`${iso(inTen)} 11:00`, `Opens ${await weekday('en', inTen, date)} 11:00`, `Öffnet ${await weekday('de', inTen, date)} 11:00`],
        ['', 'Closed', 'Geschlossen'],
      ]) {
        await s.page.unroute(`${t.site.url}/`);
        await s.page.route(`${t.site.url}/`, async (route) => {
          const response = await route.fetch();
          const html = (await response.text()).replace(/(<section class="canteen"[^>]*?)data-hours="[^"]*"( data-next="[^"]*")?/,
            `$1data-hours="11:00-14:00"${next ? ` data-next="${next}"` : ''}`);
          await route.fulfill({ response, body: html });
        });
        await s.context.clock.setFixedTime(zurichAt('15:00'));
        await s.page.goto(`${t.site.url}/`);
        const label = s.page.locator('.canteen [data-status]').first();
        await label.waitFor();
        // The text outside the Informatiker mode, in each language.
        assert.equal(await label.locator('[data-mode-text=""] > span[lang="en"]').textContent(), en);
        assert.equal(await label.locator('[data-mode-text=""] > span[lang="de"]').textContent(), de);
        assert.equal(await label.getAttribute('class'), 'status closed');
      }
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
