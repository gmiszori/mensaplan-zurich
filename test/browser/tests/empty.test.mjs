// The search bar's own button, and the page on which nothing fits: it says what was looked for and
// leads out, to the settings or to every dish, for as long as the visitor stays.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESKTOP, PHONE, dishNames, inEachBrowser, launch, openSite, switchTo } from './helpers.mjs';

inEachBrowser((t) => {
  const openWith = async (page, settings) => {
    await page.evaluate((x) => localStorage.setItem('mp', JSON.stringify({ v: 3, ...x })), settings);
    await page.reload();
    await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
  };
  const saved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('mp')));

  test('the button beside the settings opens the search bar, and closes it with its search', async () => {
    for (const device of [PHONE, DESKTOP]) {
      const s = await openSite(t, device, '10:00');
      try {
        const { page } = s;
        const all = await dishNames(page);
        assert.equal(await page.locator('#search').isVisible(), false);
        assert.equal(await page.locator('[data-setting="search"]').count(), 0, 'no setting any more');
        await page.click('#open-search');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'search', 'ready to type');
        assert.equal(await page.getAttribute('#open-search', 'aria-expanded'), 'true');
        await page.keyboard.type(all[0]);
        assert.ok((await dishNames(page)).length < all.length);
        // Left open, it is there on the next visit.
        await page.reload();
        await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
        assert.equal(await page.locator('#search').isVisible(), true);
        assert.equal(await page.getAttribute('#open-search', 'aria-expanded'), 'true');
        assert.notEqual(await page.evaluate(() => document.activeElement.id), 'search', 'no keyboard by itself');
        await page.fill('#search', 'zzzz');
        assert.deepEqual(await dishNames(page), []);
        await page.click('#open-search');
        assert.deepEqual(await dishNames(page), all, 'at once, while it closes');
        await page.waitForFunction(() => !document.getElementById('search').offsetParent);
        assert.equal((await saved(page)).search, false);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('who had the search bar on in the settings of version 2.0 finds it open, others don\'t', async () => {
    for (const [settings, open] of [[{ v: 2, search: true }, true], [{ v: 2, search: false }, false], [{ v: 2 }, false]]) {
      const s = await launch(t, PHONE);
      try {
        const { page } = s;
        await s.context.addInitScript((x) => {
          if (localStorage.getItem('mp') === null) localStorage.setItem('mp', JSON.stringify(x));
          localStorage.setItem('mp-news', '999.0.0');
          localStorage.setItem('mp-tips', JSON.stringify({ days: 0, last: '', done: ['welcome', 'fav', 'install'], shown: '', which: '' }));
        }, settings);
        for (let visit = 1; visit <= 2; visit++) {
          await page.goto(`${t.site.url}/`);
          await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
          assert.equal(await page.locator('#search').isVisible(), open, `${JSON.stringify(settings)}, visit ${visit}`);
          assert.equal(await page.getAttribute('#open-search', 'aria-expanded'), String(open));
          assert.equal(await page.evaluate(() => document.activeElement.id === 'search'), false, 'the keyboard would open');
        }
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('the search bar grows out of its button while the menus make room, and turns around on a second tap', async () => {
    for (const settings of [{}, { openAll: true }]) {
      const s = await openSite(t, PHONE, '10:00');
      try {
        const { page } = s;
        await openWith(page, settings);
        const places = () => page.evaluate(() => {
          const box = (el) => { const { left, top, width, height } = document.querySelector(el).getBoundingClientRect(); return [left, top, width, height].map(Math.round); };
          return { button: box('#open-search'), search: box('#search'), menus: box('main')[1], running: searchMotionRuns() };
          function searchMotionRuns() { return document.getAnimations().some((a) => a.effect.target.id === 'search' && a.playState === 'running'); }
        });
        // Taps the button, and notes where things are in every frame until all rests.
        const frames = () => page.evaluate(async () => {
          const seen = [];
          const box = (el) => document.querySelector(el).getBoundingClientRect();
          const note = () => seen.push({ menus: box('main').top, width: box('#search').width, top: box('#search').top });
          document.getElementById('open-search').click();
          note();
          const end = performance.now() + 700;
          while (performance.now() < end) { await new Promise(requestAnimationFrame); note(); }
          return seen;
        });
        const closed = await places();
        const opening = await frames();
        const first = opening[0];
        assert.ok(Math.abs(first.width - closed.button[2]) <= 1 && Math.abs(first.top - closed.button[1]) <= 1, `starts as the button: ${JSON.stringify(first)}`);
        assert.ok(Math.abs(first.menus - closed.menus) <= 1, 'the menus start where they were');
        const steady = (list, way) => list.every(({ menus }, i) => i === 0 || way * (menus - list[i - 1].menus) >= -0.5);
        assert.ok(steady(opening, 1), 'down, without a jump back');
        const open = await places();
        assert.ok(open.menus > closed.menus + 40 && open.search[2] > 300, JSON.stringify(open));
        const closing = await frames();
        assert.ok(Math.abs(closing[0].menus - open.menus) <= 1 && steady(closing, -1), 'and back up');
        assert.deepEqual(await places(), closed);
        // First down, then wide; and closing, first narrow, then up.
        const middle = (closed.button[2] + open.search[2]) / 2;
        for (const [name, list] of [['opening', opening], ['closing', closing.filter((f) => f.width > 0)]]) {
          assert.ok(list.some((f) => f.width < middle && f.width > closed.button[2] + 20), `${name}: some frame on the way`);
          const early = list.filter((f) => f.width > middle && f.top < open.search[1] - 4);
          assert.deepEqual(early, [], `${name}: wide only when down`);
        }

        // A second tap on the way, and a third: it ends as the last one says.
        for (const [taps, want] of [[2, closed], [3, open], [1, closed]]) {
          for (let i = 0; i < taps; i++) {
            await page.evaluate(() => document.getElementById('open-search').click());
            await page.waitForTimeout(90);
          }
          await page.waitForTimeout(700);
          const { running, ...now } = await places();
          assert.equal(running, false);
          assert.deepEqual(now, { button: want.button, search: want.search, menus: want.menus }, `${taps} taps`);
        }
        // Closed and opened again on the way, a search goes on.
        await page.click('#open-search');
        await page.fill('#search', 'zzzz');
        await page.waitForTimeout(700);
        await page.evaluate(async () => {
          document.getElementById('open-search').click();
          await new Promise((resolve) => setTimeout(resolve, 100));
          document.getElementById('open-search').click();
        });
        await page.waitForTimeout(700);
        assert.equal(await page.inputValue('#search'), 'zzzz');
        assert.deepEqual(await dishNames(page), []);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('a search far down the page goes to its first match', async () => {
    const s = await openSite(t, PHONE, '10:00');
    try {
      const { page } = s;
      await page.evaluate(() => window.scrollTo(0, 900));
      await page.waitForTimeout(300);
      await page.evaluate(() => window.scrollBy(0, -200)); // the bar is back
      await page.waitForTimeout(300);
      await page.click('#open-search');
      await page.keyboard.type('l'); // many matches: the page stays long
      await page.waitForTimeout(300);
      assert.equal(await page.evaluate(() => window.scrollY), 0);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('where nothing fits, the page says what is on, and shows everything until told otherwise', async () => {
    const s = await openSite(t, PHONE, '10:00');
    try {
      const { page } = s;
      const box = () => page.locator('#no-results').innerText().then((text) => text.replace(/\s+/g, ' ').trim());
      const all = await dishNames(page);
      const filters = { diet: 'vegan', budget: 4, campuses: ['zentrum'] };
      await openWith(page, filters);
      assert.deepEqual(await dishNames(page), []);
      assert.equal(await box(), 'No dish fits your filters: vegan, up to 4.00, Zentrum Settings Show everything');
      await page.click('#empty-settings');
      await page.waitForFunction(() => document.getElementById('settings').open);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.getElementById('settings').open);

      await page.click('#empty-all');
      assert.deepEqual((await dishNames(page)).sort(), [...all].sort());
      assert.match(await page.locator('#all-shown').innerText(), /^Your filters are off for now\. Turn them back on$/);
      const kept = await saved(page);
      assert.deepEqual([kept.diet, kept.budget, kept.campuses], ['vegan', 4, ['zentrum']], 'the settings stay');
      // On another day too, until they are turned back on.
      await switchTo(page, s.days[1]);
      assert.ok((await dishNames(page)).length > 0);
      assert.equal(await page.locator('#all-shown').isVisible(), true);
      await page.click('#all-shown button');
      assert.deepEqual(await dishNames(page), []);
      assert.equal(await page.locator('#all-shown').isVisible(), false);

      // A filter changed meanwhile brings them back, too.
      await page.click('#empty-all');
      await page.click('#open-settings');
      await page.click('#settings [data-setting="diet"] [value="vegetarian"]');
      assert.equal(await page.locator('#all-shown').isVisible(), false);
      assert.deepEqual(await dishNames(page), []);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('showing everything never shows an allergen that is filtered out', async () => {
    const s = await openSite(t, PHONE, '10:00');
    try {
      const { page } = s;
      await t.site.unknown(s.days[0]); // one dish without allergens; every other has gluten
      await openWith(page, { hide: ['gluten'], budget: 4 });
      const allergens = () => page.$$eval('.dish', (dishes) => dishes.filter((d) => d.checkVisibility()).map((d) => d.dataset.allergens));
      assert.deepEqual(await allergens(), []);
      assert.match(await page.locator('.empty-filters').innerText(), /^up to 4\.00, without gluten$/);
      await page.click('#empty-all');
      assert.deepEqual(await allergens(), ['']);
      assert.match(await page.locator('#all-shown').innerText(), /but not the allergens you filter out/);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a search that finds nothing says so, and offers everything only if that would help', async () => {
    const s = await openSite(t, { ...PHONE, viewport: { width: 320, height: 568 }, locale: 'de-CH' }, '10:00');
    try {
      const { page } = s;
      const word = (await dishNames(page))[0];
      await openWith(page, { search: true, diet: 'vegan', budget: 4 });
      const box = () => page.locator('#no-results').innerText().then((text) => text.replace(/\s+/g, ' ').trim());
      await page.fill('#search', 'zzzz');
      assert.equal(await box(), 'Kein Gericht gefunden für: «zzzz»');
      await page.fill('#search', word);
      assert.equal(await box(), `Kein Gericht passt zu deinen Filtern: «${word}», vegan, bis 4.00 Einstellungen Alles zeigen`);
      await page.click('#empty-all');
      assert.ok((await dishNames(page)).includes(word), 'the search goes on');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
