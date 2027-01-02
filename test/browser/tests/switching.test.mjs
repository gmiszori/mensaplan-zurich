// Switching days in place, through the offline worker (app.js switchDay, sw.js checkedPage).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dishNames, inEachBrowser, launch, noticeShown, openSite, PHONE, switchTo, waitFor, zurichAt } from './helpers.mjs';

// The version of the static files the page shown uses.
const versionShown = (page) => page.evaluate(() => new URL(document.querySelector('script[src*="/static/app.js"]').src).searchParams.get('v'));

// savedWith waits until every day is saved with another version than old.
const savedWith = (s, old) => waitFor(s.page, async ({ days, old }) => {
  const pages = await caches.open('mp-pages');
  for (const day of days) {
    const html = await (await pages.match(new URL(`/?day=${day}`, location.href).href))?.text();
    if (!html || html.includes(`app.js?v=${old}"`)) return false;
  }
  return true;
}, { days: s.days, old }, { timeout: 20000, polling: 200 });

// setVisible has the page go out of view ('hidden') or come back ('visible').
const setVisible = (page, state) => page.evaluate((v) => {
  Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}, state);

inEachBrowser((t) => {
  test('a saved day shows at once, without placeholders and without downloading it again', async () => {
    const s = await openSite(t);
    try {
      await s.page.evaluate(() => { window.samePage = true; });
      const switched = await switchTo(s.page, s.days[1]);
      assert.equal(switched.skeletons, false, 'the placeholders showed');
      assert.ok(switched.ms < 1500, `took ${Math.round(switched.ms)} ms`);
      assert.equal(new URL(s.page.url()).searchParams.get('day'), s.days[1]);
      assert.ok((await dishNames(s.page)).every((name) => name.endsWith('day 2')), 'not the second day\'s dishes');
      assert.equal(await s.page.evaluate(() => window.samePage), true, 'the page was loaded again');
      assert.equal(await s.page.evaluate(() => document.body.dataset.saved), undefined, 'shown as unchecked');
      // The server's answer from opening the site (under a minute ago) will do: nothing is
      // downloaded. (/api/days is asked every 10 s anyway, see the connection in app.js.)
      assert.deepEqual((await t.site.log()).filter((r) => r !== '/api/days'), []);

      // Reopened, the worker asks the server which days changed, and downloads none.
      const page = await s.reopen();
      await page.goto(`${t.site.url}/`);
      // Checked: every day is offered again.
      await page.waitForFunction(() => document.querySelectorAll('.cal a.unsaved').length === 0, null, { timeout: 10000 });
      assert.equal((await switchTo(page, s.days[2])).skeletons, false, 'the placeholders showed');
      const log = await t.site.log();
      assert.deepEqual(log.filter((r) => r !== '/api/days'), [], `downloaded: ${log}`);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('on a phone, the canteens further down come right after the first', async () => {
    // So low a screen that two of the four canteens are enough for it.
    const s = await openSite(t, { ...PHONE, viewport: { width: 390, height: 120 } }, '11:00');
    const { page } = s;
    try {
      // Picks the days one after the other, each as soon as the menus of the one before fade in, and
      // tells what showed at that moment first, and what does once nothing is left to show.
      const switched = (days) => page.evaluate(async (days) => {
        const menus = document.getElementById('canteens');
        const showing = (selector) => [...menus.querySelectorAll(selector)].filter((el) => el.checkVisibility()).length;
        const { animate } = Element.prototype;
        let first = null;
        let shown;
        Element.prototype.animate = function (frames, ...rest) {
          if (this === menus && frames[1]?.opacity === 1) {
            first ??= { cards: showing('.canteen'), y: scrollY, height: document.documentElement.scrollHeight };
            shown();
          }
          return animate.call(this, frames, ...rest);
        };
        scrollTo(0, 500);
        for (const day of days) {
          const fadesIn = new Promise((resolve) => { shown = resolve; });
          document.querySelector(`.cal a[href*="day=${day}"]`).click();
          await Promise.race([fadesIn, new Promise((resolve) => { setTimeout(resolve, 3000); })]);
        }
        await new Promise((resolve) => { setTimeout(resolve, 500); });
        Element.prototype.animate = animate;
        return { first, day: document.body.dataset.date, cards: showing('.canteen'), dishes: showing('.dish'), later: menus.querySelectorAll('.later').length };
      }, days);
      const one = await switched([s.days[1]]);
      assert.deepEqual([one.day, one.first.cards, one.first.y, one.cards, one.dishes, one.later], [s.days[1], 2, 0, 4, 12, 0], JSON.stringify(one));
      assert.ok(one.first.height > 2 * 120, 'less than two screens at first');
      // Another day before the rest shows: all of that one does.
      const two = await switched([s.days[2], s.days[3]]);
      assert.deepEqual([two.day, two.cards, two.dishes, two.later], [s.days[3], 4, 12, 0], JSON.stringify(two));
      // If that doesn't come, the one before is complete.
      await page.evaluate((day) => {
        const { fetch } = window;
        window.fetch = (url, ...rest) => (String(url).includes(day) ? Promise.reject(new TypeError('lost')) : fetch(url, ...rest));
      }, s.days[2]);
      const none = await switched([s.days[1], s.days[2]]);
      assert.deepEqual([none.day, none.cards, none.dishes, none.later], [s.days[1], 4, 12, 0], JSON.stringify(none));
      // In columns, they are all there at once, to be placed by their heights.
      await page.setViewportSize({ width: 1000, height: 120 });
      const wide = await switched([s.days[3]]);
      assert.deepEqual([wide.day, wide.first.cards, wide.cards, wide.later], [s.days[3], 4, 4, 0], JSON.stringify(wide));
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('the picker shows the days nothing matches the filters on paler, and they can still be picked', async () => {
    const s = await openSite(t);
    const { page } = s;
    // Opens the picker, waits until it has marked days other than the one shown, and closes it.
    const marked = async (want) => {
      await page.click('#when');
      await page.waitForFunction((want) => {
        const links = [...document.querySelectorAll('.cal a')];
        return links.map((a) => Number(a.classList.contains('unmatched'))).join('') === want;
      }, want, { timeout: 5000 }).catch(async () => {
        assert.equal(await page.$$eval('.cal a', (links) => links.map((a) => Number(a.classList.contains('unmatched'))).join('')), want);
      });
    };
    const close = () => page.keyboard.press('Escape');
    const set = (changes) => page.evaluate((changes) => {
      const saved = { ...JSON.parse(localStorage.getItem('mp') || '{"v":2}'), ...changes };
      localStorage.setItem('mp', JSON.stringify(saved));
    }, changes);
    const all = (digit) => digit.repeat(s.days.length);
    const only = (i) => s.days.map((_, n) => (n === i ? '0' : '1')).join('');
    try {
      await marked(all('0'));
      const colours = await page.evaluate(() => {
        const link = document.querySelector('.cal a:not([aria-current])');
        const normal = getComputedStyle(link).color;
        link.classList.add('unmatched');
        const pale = getComputedStyle(link).color;
        link.classList.remove('unmatched');
        return { normal, pale };
      });
      assert.notEqual(colours.pale, colours.normal);
      await close();

      // A search that only the third day's dishes match; their descriptions have "day3".
      await set({ search: true });
      await page.reload();
      await page.fill('#search', 'day3');
      await marked(only(2));
      assert.match(await page.locator('.cal a').nth(1).textContent(), /Nothing matches your filters/);
      assert.doesNotMatch(await page.locator('.cal a').nth(2).textContent(), /Nothing matches/);
      // A paler day still opens, with nothing on it.
      await page.locator('.cal a').nth(1).click();
      await page.waitForFunction((day) => document.body.dataset.date === day && !document.getElementById('no-results').hidden, s.days[1]);
      await page.fill('#search', '');
      await marked(all('0'));
      await close();

      // The meal counts: a search for a dish of one meal, with the other chosen.
      await page.fill('#search', 'dinner1');
      await page.click('#when');
      await page.waitForSelector('#when.morphed', { state: 'attached' });
      await page.click('[data-meal-button="lunch"]');
      await page.waitForFunction(() => !document.querySelector('#when.morphed'));
      await marked(all('1'));
      await page.waitForSelector('#when.morphed', { state: 'attached' });
      await page.click('[data-meal-button="dinner"]');
      await page.waitForFunction(() => !document.querySelector('#when.morphed'));
      await marked(all('0'));

      // The settings count, also right after opening the site: every test dish has gluten and
      // costs at least 6.50.
      for (const [changes, want] of [[{ hide: ['gluten'] }, '1'], [{ hide: [] }, '0'], [{ budget: 5 }, '1'],
        [{ budget: 5, overBelow: true }, '0'], [{ budget: undefined, campuses: ['basel'] }, '1']]) {
        await set(changes);
        await page.reload();
        await marked(all(want));
      }
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a saved day whose menus changed is downloaded again, once', async () => {
    const s = await openSite(t);
    try {
      await t.site.change(s.days[3]);
      const page = await s.reopen(); // a worker that doesn't know of the change yet
      await page.goto(`${t.site.url}/`);
      // Saving the days notices the change and saves the new copy.
      await waitFor(page, async (day) => (await (await (await caches.open('mp-pages')).match(new URL(`/?day=${day}`, location.href).href)).text()).includes('(changed)'), s.days[3]);
      await switchTo(page, s.days[3]);
      assert.ok((await dishNames(page)).some((name) => name.endsWith('(changed)')), 'the old menus are shown');
      const log = await t.site.log();
      assert.equal(log.filter((r) => r.startsWith(`/?day=${s.days[3]}`)).length, 1, `asked: ${log}`);
      assert.equal(log.filter((r) => r.startsWith('/?day=')).length, 1, `asked: ${log}`);

      // Back and forth, nothing is downloaded.
      await switchTo(page, s.days[0]);
      await switchTo(page, s.days[3]);
      assert.ok((await dishNames(page)).some((name) => name.endsWith('(changed)')));
      assert.deepEqual((await t.site.log()).filter((r) => r.startsWith('/?day=')), []);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('the address and the day button name the day shown, also when a switch is cut short or fails', async () => {
    const s = await openSite(t, undefined, '10:00');
    try {
      const { page, days } = s;
      const state = () => page.evaluate(() => ({
        shown: document.body.dataset.date,
        address: new URLSearchParams(location.search).get('day'),
        marked: new URL(document.querySelector('.cal [aria-current="page"]').href).searchParams.get('day'),
        button: document.getElementById('when-day').textContent,
        open: document.querySelectorAll('.dish details[open]').length,
      }));
      const settled = () => page.waitForFunction(() => !document.documentElement.classList.contains('loading') && document.getElementById('canteens').getAnimations().length === 0, null, { timeout: 15000 });
      await switchTo(page, days[1]);
      await switchTo(page, days[2]);
      const third = await state();

      // Back, just after tapping a dish of another day in a canteen's week.
      await page.locator('.canteen:not([hidden]) .canteen-name').first().click();
      const weekLoaded = () => page.waitForFunction(() => !document.querySelector('#week .week-dishes.loading'));
      await weekLoaded();
      const inWeek = `#week .week-day[data-day="${days[0]}"] button.week-dish`;
      if (!await page.locator(inWeek).count()) await page.click('#week [data-week-step="-1"]'); // the third day is in the week after
      await weekLoaded();
      await page.evaluate((day) => {
        document.querySelector(`#week .week-day[data-day="${day}"] button.week-dish`).click();
        history.back();
      }, days[0]);
      await page.waitForTimeout(100);
      await settled();
      const second = await state();
      assert.deepEqual([second.shown, second.address, second.marked], [days[1], days[1], days[1]]);

      // Two days picked, one after the other, that don't come: the day shown is named again.
      await page.evaluate(() => {
        window.fetch = (url, options) => new Promise((resolve, reject) => {
          setTimeout(reject, 400, new Error('no connection'));
          options?.signal?.addEventListener('abort', () => reject(new Error('cut short')));
        });
      });
      await page.evaluate(([a, b]) => {
        for (const day of [a, b]) document.querySelector(`.cal a[href^="/?day=${day}"]`).click();
      }, [days[3], days[4]]);
      await settled();
      assert.deepEqual(await state(), second);

      // Forward to a day that doesn't come.
      await page.evaluate(() => history.forward());
      await page.waitForTimeout(100);
      await settled();
      assert.deepEqual(await state(), second);
      assert.notEqual(second.button, third.button);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('offline, a saved day comes from the saved copy at once, with the offline notice', async () => {
    const s = await openSite(t);
    try {
      await t.site.mode('down=1');
      await s.context.setOffline(true);
      const switched = await switchTo(s.page, s.days[1]);
      assert.ok(switched.ms < 1500, `took ${Math.round(switched.ms)} ms`);
      assert.ok((await dishNames(s.page)).every((name) => name.endsWith('day 2')));
      await s.page.waitForFunction(() => !document.getElementById('offline').hidden, null, { timeout: 5000 });
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('on a slow connection, the saved copy comes after a short wait and is checked after', async () => {
    const s = await openSite(t);
    try {
      await t.site.mode('delay=4000'); // the server's answer to opening (see openedPage) comes after the switch
      const page = await s.reopen(); // a worker without the server's last answer
      await page.goto(`${t.site.url}/`);
      const switched = await switchTo(page, s.days[1]);
      assert.ok(switched.ms < 2000, `waited for the server: ${Math.round(switched.ms)} ms`);
      assert.ok(await page.evaluate(() => document.body.dataset.saved), 'not marked to be checked');
      // Once the server answers, the check finds the copy current: no notice, every day offered.
      await t.site.mode();
      await page.waitForFunction(() => document.getElementById('offline').hidden
        && document.querySelectorAll('.cal a.unsaved').length === 0, null, { timeout: 10000 });
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('opening the site after its menus changed opens with the new menus', async () => {
    const s = await openSite(t);
    try {
      await t.site.change(s.days[0]);
      await s.page.goto(`${t.site.url}/?day=${s.days[0]}`);
      assert.ok((await dishNames(s.page)).some((name) => name.endsWith('(changed)')), 'the saved copy opened');
      assert.equal(await s.page.evaluate(() => document.body.dataset.saved), undefined, 'marked to be checked');
      const log = await t.site.log();
      assert.equal(log.filter((r) => r.startsWith(`/?day=${s.days[0]}`)).length, 1, `asked: ${log}`);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  // The server answers after the site opened with the saved copy: of the menus, only the two
  // dishes that changed (the first lunch and dinner dish of the first canteen) are replaced.
  test('opened before the server answered, only the dishes that changed fade in anew', async () => {
    const s = await openSite(t);
    try {
      await t.site.change(s.days[0]);
      await t.site.mode('delay=1500'); // longer than opening waits for the server
      await s.page.goto(`${t.site.url}/?day=${s.days[0]}`);
      assert.ok(await s.page.evaluate(() => document.body.dataset.saved), 'not the saved copy');
      await s.page.evaluate(() => {
        window.samePage = true;
        window.namesBefore = new Set([...document.querySelectorAll('.dish')].map((dish) => dish.dataset.name));
        for (const el of document.querySelectorAll('.canteen, .dish')) el.dataset.mark = '';
        const grid = document.getElementById('canteens');
        const animate = grid.animate.bind(grid);
        grid.animate = (...args) => {
          window.gridFaded = true;
          return animate(...args);
        };
      });
      // The test site's menus stay changed from the tests before: a name that wasn't there.
      await s.page.waitForFunction(() => [...document.querySelectorAll('.dish')].some((dish) => !window.namesBefore.has(dish.dataset.name)), null, { timeout: 10000 });
      await new Promise((resolve) => setTimeout(resolve, 500)); // they fade in
      assert.equal(await s.page.evaluate(() => window.samePage), true, 'the page was loaded again');
      assert.equal(await s.page.evaluate(() => window.gridFaded), undefined, 'all the menus faded');
      assert.equal(await s.page.evaluate(() => document.body.dataset.saved), undefined, 'still marked to be checked');
      const replaced = await s.page.$$eval('.canteen:not([data-mark]), .dish:not([data-mark])', (els) => els.map((el) => el.dataset.name || el.dataset.id));
      assert.equal(replaced.length, 2, `replaced: ${replaced}`);
      assert.ok(replaced.every((name) => name.endsWith('(changed)')), `replaced: ${replaced}`);
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('a photo that came later fades in on its dish alone', async () => {
    const s = await openSite(t);
    try {
      const [, canteen] = (await t.site.photo(s.days[0])).split(' ');
      await t.site.mode('delay=1500'); // longer than opening waits for the server
      await s.page.goto(`${t.site.url}/?day=${s.days[0]}`); // the saved copy, checked after
      const lunch = `.canteen[data-id="${canteen}"] .dishes[data-meal="lunch"]`;
      const thumbs = await s.page.$$eval(`${lunch} .thumb`, (imgs) => imgs.map((img) => img.getAttribute('src')));
      assert.equal(thumbs.length, 2);
      await s.page.evaluate(() => {
        window.samePage = true;
        for (const dish of document.querySelectorAll('.dish')) dish.dataset.mark = '';
      });
      await s.page.waitForFunction((lunch) => document.querySelectorAll(`${lunch} .thumb`).length === 3, lunch, { timeout: 10000 });
      // The new photo is loaded as it shows (the others may wait for the lunch to show).
      await waitFor(s.page, ({ lunch, thumbs }) => [...document.querySelectorAll(`${lunch} .thumb`)]
        .find((img) => !thumbs.includes(img.getAttribute('src')))?.naturalWidth > 0, { lunch, thumbs }, { timeout: 3000 });
      assert.equal(await s.page.evaluate(() => window.samePage), true, 'the page was loaded again');
      const replaced = await s.page.$$eval('.dish:not([data-mark])', (dishes) => dishes.map((dish) => dish.querySelector('.thumb')?.getAttribute('src')));
      assert.equal(replaced.length, 1, 'other dishes were replaced');
      assert.ok(replaced[0] && !thumbs.includes(replaced[0]), 'the dish with the new photo was not');
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('new menus come in where the visitor is, with the dish they opened still open', async () => {
    const s = await openSite(t);
    try {
      await t.site.change(s.days[0]);
      await t.site.mode('delay=1500'); // the server answers once a dish is open
      await s.page.goto(`${t.site.url}/?day=${s.days[0]}`); // the saved copy, checked after
      await s.page.evaluate(() => { window.samePage = true; });
      await s.page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      await s.page.locator('.dishes:not([hidden]) > .dish:not([hidden]) summary').last().click();
      await new Promise((resolve) => setTimeout(resolve, 800)); // it opens
      const place = () => s.page.evaluate(() => {
        const dish = document.querySelector('.dish details[open]')?.closest('.dish');
        return { dish: dish?.dataset.name, top: Math.round(dish?.getBoundingClientRect().top), scrolled: scrollY };
      });
      const before = await place();
      assert.ok(before.dish && before.scrolled > 0, `opened ${JSON.stringify(before)}`);
      await s.page.waitForFunction(() => [...document.querySelectorAll('.name-text')].some((n) => n.textContent.endsWith('(changed)')), null, { timeout: 15000 });
      await new Promise((resolve) => setTimeout(resolve, 1000)); // the menus fade in
      const after = await place();
      assert.equal(after.dish, before.dish, 'the open dish closed');
      assert.ok(Math.abs(after.top - before.top) <= 2, `moved from ${before.top} to ${after.top}`);
      assert.equal(await s.page.evaluate(() => window.samePage), true, 'the page was loaded again');
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  // The first dish of the first canteen, renamed while open, stays open in its new copy, with
  // its large photo.
  test('a dish that changes while open stays open', async () => {
    const s = await openSite(t);
    try {
      await t.site.change(s.days[0]);
      await t.site.mode('delay=1500'); // the server answers once the dish is open
      await s.page.goto(`${t.site.url}/?day=${s.days[0]}`);
      await s.page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      await s.page.locator('.canteen:not([hidden]) .dishes:not([hidden]) > .dish:first-child summary').first().click();
      await s.page.waitForFunction(() => document.querySelector('.dish details[open].expanded') && !document.querySelector('.dish details[open]').getAttribute('style'));
      const name = await s.page.evaluate(() => document.querySelector('.dish details[open]').closest('.dish').dataset.name);
      await s.page.waitForFunction((name) => [...document.querySelectorAll('.dish')].some((dish) => dish.dataset.name === `${name} (changed)`), name, { timeout: 15000 });
      await new Promise((resolve) => setTimeout(resolve, 1000)); // it fades in
      const open = await s.page.evaluate(() => [...document.querySelectorAll('.dish details[open]')].map((d) => ({
        name: d.closest('.dish').dataset.name, expanded: d.classList.contains('expanded'), opacity: getComputedStyle(d.closest('.dish')).opacity,
      })));
      assert.deepEqual(open, [{ name: `${name} (changed)`, expanded: true, opacity: '1' }]);
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('after a deploy, opening the site opens the new version, and saves every day with it', async () => {
    const s = await openSite(t);
    try {
      await t.site.mode('deployed=1');
      const versionShown = (page) => page.evaluate(() => new URL(document.querySelector('script[src*="/static/app.js"]').src).searchParams.get('v'));
      const old = await versionShown(s.page);
      await s.page.goto(`${t.site.url}/?day=${s.days[0]}`);
      assert.notEqual(await versionShown(s.page), old, 'the old version opened');
      assert.equal(await s.page.evaluate(() => document.body.dataset.saved), undefined, 'marked to be checked');
      // Every day is saved again, with the new version, each downloaded once.
      await waitFor(s.page, async ({ days, old }) => {
        const pages = await caches.open('mp-pages');
        for (const day of days) {
          const html = await (await pages.match(new URL(`/?day=${day}`, location.href).href))?.text();
          if (!html || html.includes(`app.js?v=${old}"`)) return false;
        }
        return true;
      }, { days: s.days, old }, { timeout: 20000, polling: 200 });
      await new Promise((resolve) => setTimeout(resolve, 1000)); // time to download a day twice
      const fetched = (await t.site.log()).filter((entry) => entry.startsWith('/?day='));
      for (const day of s.days) {
        assert.equal(fetched.filter((entry) => new URLSearchParams(entry.slice(2)).get('day') === day).length, 1, `${day}, downloaded: ${fetched.join(', ')}`);
      }
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('after a deploy, opened before the server answered, the saved copy stays, and the next start opens the new version', async () => {
    const s = await openSite(t);
    try {
      await t.site.mode('deployed=1&delay=1500'); // longer than opening waits for the server
      await s.page.goto(`${t.site.url}/?day=${s.days[0]}`); // the saved copy, checked after
      await s.page.evaluate(() => { window.samePage = true; });
      await t.site.mode('deployed=1'); // the rest comes quickly
      const versionShown = (page) => page.evaluate(() => new URL(document.querySelector('script[src*="/static/app.js"]').src).searchParams.get('v'));
      const old = await versionShown(s.page);
      assert.ok(await s.page.evaluate(() => document.body.dataset.saved), 'not the saved copy');
      // Every day is saved again, with the new version.
      await waitFor(s.page, async ({ days, old }) => {
        const pages = await caches.open('mp-pages');
        for (const day of days) {
          const html = await (await pages.match(new URL(`/?day=${day}`, location.href).href))?.text();
          if (!html || html.includes(`app.js?v=${old}"`)) return false;
        }
        return true;
      }, { days: s.days, old }, { timeout: 20000, polling: 200 });
      await new Promise((resolve) => setTimeout(resolve, 1000)); // time to load the page again, or a day twice
      assert.equal(await s.page.evaluate(() => window.samePage), true, 'the page was loaded again');
      assert.equal(await versionShown(s.page), old);
      const fetched = (await t.site.log()).filter((entry) => entry.startsWith('/?day='));
      for (const day of s.days) {
        assert.equal(fetched.filter((entry) => new URLSearchParams(entry.slice(2)).get('day') === day).length, 1, `${day}, downloaded: ${fetched.join(', ')}`);
      }

      const page = await s.reopen();
      await page.goto(`${t.site.url}/?day=${s.days[0]}`);
      assert.notEqual(await versionShown(page), old, 'the next start shows the old version');
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('after a deploy, a new page that takes its time still opens, rather than the old version', async () => {
    const s = await openSite(t);
    try {
      const old = await versionShown(s.page);
      await t.site.mode('deployed=1&pagedelay=1800'); // longer than opening waits for new menus
      await s.page.goto(`${t.site.url}/?day=${s.days[0]}`);
      assert.notEqual(await versionShown(s.page), old, 'the old version opened');
      // Without a deploy, new menus are not waited for that long: they come into the open page.
      await t.site.mode('deployed=1');
      await savedWith(s, old);
      await t.site.change(s.days[0]);
      await t.site.mode('deployed=1&pagedelay=1800');
      await s.page.goto(`${t.site.url}/?day=${s.days[0]}`);
      assert.ok(await s.page.evaluate(() => document.body.dataset.saved), 'waited for new menus');
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('a page left open during a deploy opens the new version when the visitor comes back, unless they use it already', async () => {
    const s = await openSite(t);
    try {
      const { page } = s;
      const old = await versionShown(page);
      const away = async (minutes) => {
        await setVisible(page, 'hidden');
        await s.context.clock.setFixedTime(await page.evaluate(() => Date.now()) + minutes * 60000);
        await setVisible(page, 'visible');
      };
      await page.evaluate(() => { window.samePage = true; });
      await away(6);
      await page.waitForTimeout(700);
      assert.equal(await page.evaluate(() => window.samePage), true, 'loaded again without a new version');

      // Tapped before the server answered: the page stays.
      await t.site.mode('deployed=1&delay=700');
      await away(6);
      await page.click('#open-settings');
      await page.waitForTimeout(1500);
      assert.equal(await page.evaluate(() => window.samePage && document.getElementById('settings').open), true, 'loaded again under the visitor');
      // A short while away changes nothing either; a longer one does.
      await t.site.mode('deployed=1');
      await away(1);
      await page.waitForTimeout(700);
      assert.equal(await page.evaluate(() => window.samePage), true, 'loaded again after a minute');
      await away(6);
      await waitFor(page, () => !window.samePage && !document.documentElement.classList.contains('loading'));
      assert.notEqual(await versionShown(page), old, 'still the old version');

      // Not knowing of the deploy, and not used: the new version at once.
      await t.site.mode();
      await page.goto(`${t.site.url}/`);
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      assert.equal(await versionShown(page), old);
      await page.evaluate(() => { window.samePage = true; });
      await t.site.mode('deployed=1');
      await away(6);
      await waitFor(page, () => !window.samePage && !document.documentElement.classList.contains('loading'));
      assert.notEqual(await versionShown(page), old, 'the old version after coming back');
      assert.equal(await page.evaluate(() => document.body.inert), false);
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('a new version that comes with new menus never loads the page again under the visitor, only once they were away', async () => {
    const s = await openSite(t);
    try {
      const { page } = s;
      const old = await versionShown(page);
      await t.site.change(s.days[0]);
      await t.site.mode('deployed=1&delay=1500'); // longer than opening waits for the server
      await page.goto(`${t.site.url}/?day=${s.days[0]}`);
      assert.ok(await page.evaluate(() => document.body.dataset.saved), 'not the saved copy');
      await page.evaluate(() => { window.samePage = true; });
      await page.click('#open-settings');
      await t.site.mode('deployed=1');
      await savedWith(s, old);
      await page.waitForTimeout(1500); // time to load the page again
      assert.equal(await page.evaluate(() => window.samePage && document.getElementById('settings').open), true, 'the page was loaded again');
      assert.equal(await versionShown(page), old);

      // Away for a minute: as the visitor left it. For longer: the new version.
      const away = async (minutes) => {
        await setVisible(page, 'hidden');
        await s.context.clock.setFixedTime(Date.now() + minutes * 60000);
        await setVisible(page, 'visible');
      };
      await away(1);
      await page.waitForTimeout(700);
      assert.equal(await page.evaluate(() => window.samePage), true, 'loaded again after a minute');
      await away(10);
      await waitFor(page, () => !window.samePage && !document.documentElement.classList.contains('loading'));
      assert.notEqual(await versionShown(page), old, 'still the old version');
      assert.equal(await page.evaluate(() => document.body.inert), false);
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('a page left open overnight can\'t be used while today\'s comes in its place', async () => {
    const s = await openSite(t);
    try {
      const { page } = s;
      await page.evaluate(() => { window.samePage = true; });
      await page.click('#open-settings');
      await t.site.mode('delay=1500');
      await setVisible(page, 'hidden');
      await s.context.clock.setFixedTime(Date.now() + 24 * 3600 * 1000); // the next day, for the page
      const state = await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
        return { inert: document.body.inert, settings: document.getElementById('settings').open, placeholders: document.documentElement.matches('.loading.waiting') };
      });
      assert.deepEqual(state, { inert: true, settings: false, placeholders: true });
      await waitFor(page, () => !window.samePage && !document.documentElement.classList.contains('loading'));
      assert.equal(await page.evaluate(() => document.body.inert), false);
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('a saved day that has passed is not offered, and is deleted once the page opened', async () => {
    const s = await openSite(t);
    try {
      const past = new URL('/?day=2000-01-03', t.site.url).href;
      await s.page.evaluate(async ({ day, past }) => {
        const pages = await caches.open('mp-pages');
        await pages.put(past, await pages.match(new URL(`/?day=${day}`, location.href).href));
      }, { day: s.days[0], past });
      const { page } = s;
      // Every page shown, with the days it offers, also one loaded again right away.
      await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
        sessionStorage.setItem('shown', `${sessionStorage.getItem('shown') || ''} ${document.body.dataset.date}/${document.body.dataset.savedDays || ''}`);
      }));
      await page.goto(`${t.site.url}/`);
      await waitFor(page, async (past) => !(await (await caches.open('mp-pages')).match(past)), past);
      const shown = await page.evaluate(() => sessionStorage.getItem('shown'));
      assert.ok(shown.trim().startsWith(`${s.days[0]}/`) && !shown.includes('2000-01-03'), `shown: ${shown}`);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  // iPhones in flight mode don't fail requests, they keep them waiting. Going offline while the
  // offline worker still saves the large photos must not keep the saved pages from working.
  test('going offline while photos are still being saved, the saved site still works', async () => {
    const s = await launch(t);
    try {
      await t.site.mode('photodelay=1000'); // the large photos take a while
      await s.page.goto(`${t.site.url}/`);
      const days = await s.page.$$eval('.cal a[data-day-link]', (links) => links.length);
      // The pages and their scripts are saved, a large photo is on its way.
      await waitFor(s.page, async (days) => {
        const names = await caches.keys();
        const count = async (name) => (names.includes(name) ? (await (await caches.open(name)).keys()).length : 0);
        return await count('mp-pages') === days && names.some((name) => name.startsWith('mp-static-'))
          && (await (await caches.open('mp-photos')).keys()).some((r) => r.url.includes('-large'));
      }, days, { timeout: 20000, polling: 200 });

      await t.site.mode('hang=1');
      await s.page.goto(`${t.site.url}/`, { waitUntil: 'commit' });
      // The script runs: it shows the offline notice, and the day picker opens.
      await s.page.waitForFunction(() => document.getElementById('offline') && !document.getElementById('offline').hidden, null, { timeout: 5000 });
      await s.page.click('#when');
      await s.page.waitForSelector('#when.morphed', { state: 'attached', timeout: 5000 });
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  // The page asks the server every minute, and as soon as the visitor comes back.
  test('new menus come into a page left open, without loading it again', async () => {
    const s = await openSite(t);
    try {
      const { page } = s;
      await waitFor(page, () => Boolean(navigator.serviceWorker.controller));
      await page.evaluate(() => {
        window.samePage = true;
        window.still = document.querySelectorAll('.canteen:not([hidden])')[1].querySelector('.dish');
        window.scrollTo(0, 200);
      });
      const names = () => page.$$eval('.name-text', (all) => all.filter((n) => n.textContent.includes('(changed)')).length);
      const before = await names();
      await t.site.change(s.days[0]);
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await waitFor(page, (n) => [...document.querySelectorAll('.name-text')].filter((x) => x.textContent.includes('(changed)')).length > n
        || document.querySelector('.name-text')?.textContent.endsWith('(changed) (changed)'), before);
      await page.waitForTimeout(600);
      const after = await page.evaluate(() => ({ same: window.samePage, still: window.still.isConnected, y: scrollY, opacity: getComputedStyle(document.getElementById('canteens')).opacity }));
      assert.deepEqual(after, { same: true, still: true, y: 200, opacity: '1' });
      // Then the page is current: it asks for no page again.
      await t.site.log();
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.waitForTimeout(800);
      assert.deepEqual((await t.site.log()).filter((entry) => entry.startsWith(`/?day=${s.days[0]}`)), []);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('the message that a day has no menus stays, and the menus below it keep still', async () => {
    const s = await openSite(t);
    try {
      const { page } = s;
      await waitFor(page, () => Boolean(navigator.serviceWorker.controller));
      const notes = () => page.$$eval('main > p.notice:not([id])', (all) => all.map((n) => n.innerText.trim()));
      const open = async (address) => {
        await page.goto(`${t.site.url}${address}`);
        await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
        await page.evaluate(() => { window.still = document.querySelectorAll('.canteen:not([hidden])')[1].querySelector('.dish'); });
        const all = await notes();
        assert.equal(all.length, 1, `${address}: ${all}`);
        assert.match(all[0], /^No menus for .+\. Showing .+\.$/);
        return all;
      };
      const stays = async (before) => {
        await page.evaluate(() => {
          window.lowest = 1;
          const look = () => { window.lowest = Math.min(window.lowest, getComputedStyle(document.getElementById('canteens')).opacity); requestAnimationFrame(look); };
          look();
          document.dispatchEvent(new Event('visibilitychange')); // asks the server, as every few seconds
        });
        await page.waitForTimeout(1500);
        assert.deepEqual(await notes(), before);
        assert.deepEqual(await page.evaluate(() => [window.still.isConnected, window.lowest]), [true, 1], 'the menus were replaced');
      };
      // A day without menus: the last one that has some shows.
      const far = await open('/?day=2099-01-01');
      await stays(far);
      // New menus change only their dish; the message is still true.
      const shown = await page.evaluate(() => document.body.dataset.date);
      await t.site.change(shown);
      await stays(far);
      assert.match(await page.locator('.name-text').first().textContent(), /\(changed\)/);
      // Without a day in the address, on a day without menus: also when the saved copy opens.
      await s.context.clock.setFixedTime(Date.now() - 24 * 60 * 60 * 1000);
      await stays(await open('/'));
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('new menus come in also when the offline worker was stopped while it fetched them', async () => {
    for (const savedCopy of [false, true]) {
      const s = await openSite(t);
      try {
        const { page } = s;
        await waitFor(page, () => Boolean(navigator.serviceWorker.controller));
        // The worker doesn't answer until it works again.
        const stopWorker = () => {
          const post = ServiceWorker.prototype.postMessage;
          ServiceWorker.prototype.postMessage = function postMessage(message, ports) {
            if (!message.refresh || window.working) return post.call(this, message, ports);
            window.asked = (window.asked || 0) + 1;
            return undefined;
          };
        };
        await page.clock.install();
        if (savedCopy) {
          await page.addInitScript(stopWorker);
          await t.site.mode('delay=1500'); // the saved copy opens, checked after
          await page.goto(`${t.site.url}/?day=${s.days[0]}`);
          assert.ok(await page.evaluate(() => document.body.dataset.saved), 'not the saved copy');
          await t.site.change(s.days[0]);
          await t.site.mode();
        } else {
          await page.evaluate(stopWorker);
          await t.site.change(s.days[0]);
        }
        // The server can be reached: a saved copy asks again then, for nothing as well.
        await page.evaluate(() => window.dispatchEvent(new Event('online')));
        await waitFor(page, (times) => window.asked >= times, savedCopy ? 2 : 1);
        const name = () => page.locator('.canteen[data-order="0"] .dish[data-order="0"] .name-text').first().textContent();
        const before = await name();
        await page.waitForTimeout(500);
        assert.equal(await name(), before);
        await page.evaluate(() => { window.working = true; });
        await page.clock.fastForward(25000);
        await waitFor(page, (was) => document.querySelector('.canteen[data-order="0"] .dish[data-order="0"] .name-text').textContent === `${was} (changed)`, before);
        assert.equal(await noticeShown(page), false);
        assert.deepEqual(s.errors, []);
      } finally {
        await t.site.mode();
        await s.close();
      }
    }
  });

  test('a later day left open overnight becomes today, and leaves once it has passed', async () => {
    const s = await openSite(t);
    try {
      const { page, days } = s;
      const noonOf = (i) => zurichAt('12:00').getTime() + i * 24 * 3600 * 1000;
      const back = async (time) => {
        await setVisible(page, 'hidden');
        await s.context.clock.setFixedTime(time);
        await setVisible(page, 'visible');
      };
      const labels = () => page.$$eval('.canteen:not([hidden]) [data-status]', (all) => all.filter((l) => l.checkVisibility()).map((l) => l.innerText));
      await switchTo(page, days[1]);
      await page.evaluate(() => { window.samePage = true; });
      assert.deepEqual(await labels(), []);
      await back(noonOf(1));
      assert.ok((await labels()).length > 0 && (await labels()).every((text) => text === 'Open · 2h 00'), String(await labels()));
      assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-other-day')), false);
      assert.equal(await page.evaluate(() => window.samePage), true);
      // Its day over, the current menus come.
      await back(noonOf(2));
      await waitFor(page, () => !window.samePage && !document.documentElement.classList.contains('loading'));

      // Asleep for all of its day.
      await s.context.clock.setFixedTime(noonOf(0));
      await page.goto(`${t.site.url}/?day=${days[1]}`);
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      await page.evaluate(() => { window.samePage = true; });
      await back(noonOf(2));
      await waitFor(page, () => !window.samePage && !document.documentElement.classList.contains('loading'));
      // The test site's own clock is two days behind now: it sends a day that has passed for this
      // device, which stays, rather than loading again and again.
      assert.equal(await page.evaluate(() => document.body.dataset.date), days[0]);
      await page.evaluate(() => { window.samePage = true; });
      await back(noonOf(2) + 60000);
      await page.waitForTimeout(700);
      assert.equal(await page.evaluate(() => window.samePage), true, 'loaded again');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('back after a deploy, the page left shows its menus again', async () => {
    const s = await launch(t, { ...PHONE, serviceWorkers: 'block' });
    try {
      const { page } = s;
      await page.goto(`${t.site.url}/`);
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      const days = await page.$$eval('.cal a[data-day-link]', (links) => links.map((a) => new URL(a.href).searchParams.get('day')));
      const button = await page.locator('#when-day').textContent();
      // The browser keeps the page it leaves: here it doesn't leave it at all (204), and is told that it is back.
      let left = false;
      await page.route((url) => url.pathname === '/', (r) => {
        if (!r.request().isNavigationRequest()) return r.continue();
        left = true;
        return r.fulfill({ status: 204 });
      });
      await t.site.mode('deployed=1');
      await page.evaluate((day) => document.querySelector(`.cal a[href="/?day=${day}"]`).click(), days[1]);
      for (let i = 0; i < 50 && !left; i++) await page.waitForTimeout(100);
      await page.waitForTimeout(300);
      const opacity = () => page.$eval('#canteens', (grid) => getComputedStyle(grid).opacity);
      assert.deepEqual([left, await opacity()], [true, '0']);
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
      assert.equal(await opacity(), '1');
      assert.equal(await page.locator('#when-day').textContent(), button);
      await t.site.mode();
      await switchTo(page, days[2]);
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('the meal picked stays for the other days, also once newer menus came in', async () => {
    const s = await openSite(t, undefined, '10:00');
    try {
      const { page, days } = s;
      await waitFor(page, () => Boolean(navigator.serviceWorker.controller));
      const links = () => page.$$eval('.cal a[data-day-link]', (all) => [...new Set(all.map((a) => new URL(a.href).searchParams.get('meal')))]);
      const newMenus = async () => {
        const before = await page.locator('.name-text').allTextContents();
        await t.site.change(days[0]);
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await waitFor(page, (was) => [...document.querySelectorAll('.name-text')].some((n, i) => n.textContent !== was[i]), before);
      };
      await newMenus();
      assert.deepEqual(await links(), [null], 'no meal was picked');
      await page.click('#when');
      await page.waitForSelector('#when.morphed', { state: 'attached' });
      await page.click('[data-meal-button="dinner"]');
      assert.deepEqual(await links(), ['dinner']);
      await newMenus();
      assert.deepEqual(await links(), ['dinner']);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
