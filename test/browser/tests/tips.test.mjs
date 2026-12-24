// Tips for new visitors (tips.js): the card to add the site to the home screen, the welcome card,
// the favourite canteens line.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESKTOP, PHONE, inEachBrowser, launch, zurichAt } from './helpers.mjs';

const IPHONE = { ...PHONE, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' };
const IPHONE_CHROME = { ...PHONE, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1' };
const ANDROID = { ...PHONE, userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' };
const ready = (page) => page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
const store = (page, items) => page.addInitScript((i) => {
  if (sessionStorage.getItem('seeded')) return;
  sessionStorage.setItem('seeded', '1');
  for (const [key, value] of Object.entries(i)) localStorage.setItem(key, JSON.stringify(value));
}, items);
const visible = (page, selector) => page.$eval(selector, (el) => !el.hidden && el.offsetParent !== null).catch(() => false);
const tips = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('mp-tips')));

inEachBrowser((t) => {
  test('a new visitor is welcomed with the diet and campuses, until done', async () => {
    const s = await launch(t);
    try {
      await s.page.goto(`${t.site.url}/`);
      await ready(s.page);
      assert.equal(await visible(s.page, '#tip-welcome'), true);
      // Not yet the favourites: they wait for a dish to be opened (see the test below).
      assert.equal(await s.page.locator('.tip-fav').count(), 0);
      await s.page.click('#tip-welcome [data-tip-setting="diet"] [value="vegan"]');
      assert.equal(await s.page.getAttribute('#tip-welcome [value="vegan"]', 'aria-pressed'), 'true');
      assert.equal(await s.page.getAttribute('#settings [data-setting="diet"] [value="vegan"]', 'aria-pressed'), 'true', 'the settings agree');
      const campus = await s.page.getAttribute('#tip-welcome [data-tip-setting="campuses"] button', 'value');
      await s.page.click(`#tip-welcome [data-tip-setting="campuses"] [value="${campus}"]`);
      const settings = await s.page.evaluate(() => JSON.parse(localStorage.getItem('mp')));
      assert.equal(settings.diet, 'vegan');
      assert.deepEqual(settings.campuses, [campus]);
      // Still there when the page is opened again the same day, until done.
      await s.page.reload();
      await ready(s.page);
      assert.equal(await visible(s.page, '#tip-welcome'), true);
      await s.page.click('#tip-welcome .tip-done');
      assert.equal(await visible(s.page, '#tip-welcome'), false);
      await s.page.reload();
      await ready(s.page);
      assert.equal(await visible(s.page, '#tip-welcome'), false);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a visitor from before is not welcomed or told about favourites, but offered the home screen', async () => {
    for (const [key, value] of [['mp', { v: 2, diet: 'vegetarian' }], ['mp-stats', '2026-12-01']]) {
      const s = await launch(t, IPHONE);
      await s.context.clock.setFixedTime(zurichAt('10:00')); // lunch shown
      try {
        await store(s.page, { [key]: value });
        await s.page.goto(`${t.site.url}/`);
        await ready(s.page);
        assert.equal(await visible(s.page, '#tip-welcome'), false, key);
        assert.deepEqual((await tips(s.page)).done, ['welcome', 'fav'], key);
        // The phone is offered the home screen; nothing comes after it, nor a favourites line.
        assert.equal(await visible(s.page, '#tip-install'), true, key);
        await s.page.click('#tip-install [data-tip-close]');
        assert.equal(await visible(s.page, '#tip-welcome'), false, key);
        await s.page.locator('.canteen:not([hidden]) .dish:not([hidden]) summary').first().click();
        await s.page.waitForTimeout(800);
        assert.equal(await s.page.locator('.tip-fav').count(), 0, key);
      } finally {
        await s.close();
      }
    }
  });

  test('on a computer, the welcome is a window in the middle of the screen; Escape is "Later"', async () => {
    const s = await launch(t, DESKTOP);
    try {
      await s.page.goto(`${t.site.url}/`);
      await ready(s.page);
      await s.page.locator('#tip-window[open] #tip-welcome').waitFor();
      const [box, width, height] = await s.page.evaluate(() => [document.getElementById('tip-window').getBoundingClientRect().toJSON(), innerWidth, innerHeight]);
      assert.ok(Math.abs(box.left + box.width / 2 - width / 2) < 2, 'centred across');
      assert.ok(Math.abs(box.top + box.height / 2 - height / 2) < 2, 'centred down');
      // Its choices work as on a phone.
      await s.page.click('#tip-welcome [data-tip-setting="diet"] [value="vegan"]');
      assert.equal(await s.page.getAttribute('#settings [data-setting="diet"] [value="vegan"]', 'aria-pressed'), 'true');
      await s.page.keyboard.press('Escape');
      await s.page.waitForFunction(() => !document.getElementById('tip-window').open && JSON.parse(localStorage.getItem('mp-tips')).which === '');
      const later = await tips(s.page);
      assert.ok(!later.done.includes('welcome'), 'not done: "Later"');
      assert.equal(later.which, '');
      // Done closes it for good.
      await s.page.evaluate(() => {
        const t = JSON.parse(localStorage.getItem('mp-tips'));
        localStorage.setItem('mp-tips', JSON.stringify({ ...t, shown: '2000-01-01' }));
      });
      await s.page.reload();
      await ready(s.page);
      await s.page.locator('#tip-window[open] #tip-welcome').waitFor();
      await s.page.click('#tip-welcome .tip-done');
      await s.page.waitForFunction(() => !document.getElementById('tip-window').open);
      assert.ok((await tips(s.page)).done.includes('welcome'));
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('"Later" hides the welcome until the next day', async () => {
    const s = await launch(t);
    try {
      await s.page.goto(`${t.site.url}/`);
      await ready(s.page);
      await s.page.click('#tip-welcome [data-tip-later]');
      assert.equal(await visible(s.page, '#tip-welcome'), false);
      await s.page.reload();
      await ready(s.page);
      assert.equal(await visible(s.page, '#tip-welcome'), false, 'again the same day');
      await s.page.evaluate(() => {
        const t = JSON.parse(localStorage.getItem('mp-tips'));
        localStorage.setItem('mp-tips', JSON.stringify({ ...t, shown: '2000-01-01' }));
      });
      await s.page.reload();
      await ready(s.page);
      assert.equal(await visible(s.page, '#tip-welcome'), true, 'not again the next day');
      assert.ok(!(await tips(s.page)).done.includes('welcome'));
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('on the first day, a dish opened makes its canteen say how to make it a favourite, where nothing has to move', async () => {
    const s = await launch(t);
    await s.context.clock.setFixedTime(zurichAt('10:00')); // lunch shown
    try {
      await s.page.goto(`${t.site.url}/`);
      await ready(s.page);
      // On a short screen, a dish opened fills it from right below the top bar: its canteen's
      // name is above, and the page doesn't scroll for the tip, so it waits.
      const shown = '.dishes:not([hidden]) > .dish:not([hidden])';
      await s.page.setViewportSize({ width: 390, height: 520 });
      const first = s.page.locator('.canteen:not([hidden])').nth(1).locator(`${shown} summary`).last();
      await first.click();
      await s.page.waitForFunction(() => document.querySelector('.dish details[open]'));
      await s.page.waitForTimeout(800);
      assert.equal(await s.page.locator('.tip-fav').count(), 0, 'not where its name is off screen');
      assert.ok(!(await tips(s.page)).done.includes('fav'));
      await first.click(); // closed again
      await s.page.waitForFunction(() => !document.querySelector('.dish details[open]'));
      await s.page.setViewportSize(PHONE.viewport);
      // The first dish of a canteen: its name stays on screen, under the tip's arrow.
      const card = s.page.locator('.canteen:not([hidden])').nth(1);
      await card.locator('.dish:not([hidden]) summary').first().click();
      await card.locator('.tip-fav').waitFor();
      const [star, arrow, name, bar] = await card.evaluate((c) => {
        const box = c.querySelector('[data-favourite]').getBoundingClientRect();
        const tip = c.querySelector('.tip-fav');
        return [box.left + box.width / 2, tip.getBoundingClientRect().left + parseFloat(tip.style.getPropertyValue('--arrow-x')),
          c.querySelector('.canteen-head').getBoundingClientRect().top, document.getElementById('topbar').offsetHeight];
      });
      assert.ok(Math.abs(star - arrow) < 1, `star at ${star}, arrow at ${arrow}`);
      assert.ok(name >= bar, `the name at ${name}, below the bar (${bar})`);
      assert.equal(await s.page.locator('.tip-fav').count(), 1);
      // Making the canteen a favourite is what it asked: it goes, and doesn't come back.
      await card.locator('[data-favourite]').click();
      assert.equal(await s.page.locator('.tip-fav').count(), 0);
      assert.ok((await tips(s.page)).done.includes('fav'));
      await s.page.reload();
      await ready(s.page);
      await s.page.waitForTimeout(500);
      assert.equal(await s.page.locator('.tip-fav').count(), 0);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('when the first day had no place for it, the next day says it under the first canteen as the page opens', async () => {
    const s = await launch(t);
    await s.context.clock.setFixedTime(zurichAt('10:00')); // lunch shown
    try {
      await store(s.page, { mp: { v: 2 }, 'mp-tips': { done: ['welcome'], shown: '2000-01-01', which: 'welcome' } });
      await s.page.goto(`${t.site.url}/`);
      await ready(s.page);
      await s.page.locator('.canteen:not([hidden])').first().locator('.tip-fav').waitFor();
      const t2 = await tips(s.page);
      assert.equal(t2.which, 'fav');
      assert.ok(t2.done.includes('fav'));
      // Its arrow points at the star, though the menus were still hidden when it was added.
      const off = await s.page.evaluate(() => {
        const tip = document.querySelector('.tip-fav');
        const star = tip.closest('.canteen').querySelector('[data-favourite]').getBoundingClientRect();
        return tip.getBoundingClientRect().left + parseFloat(tip.style.getPropertyValue('--arrow-x')) - (star.left + star.width / 2);
      });
      assert.ok(Math.abs(off) < 1, `the arrow is ${off}px beside the star`);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('from the first visit, a phone is offered the home screen, and welcomed once that is closed', async () => {
    const s = await launch(t, IPHONE);
    try {
      await s.page.goto(`${t.site.url}/`);
      await ready(s.page);
      assert.equal(await visible(s.page, '#tip-install'), true);
      assert.equal(await visible(s.page, '#tip-welcome'), false, 'nothing to choose before it is on the home screen');
      assert.match(await s.page.locator('#tip-install .tip-text').filter({ visible: true }).innerText(), /Safari deletes everything you save here .* after 7 days/);
      // "Later": nothing more today, and the same card the next day.
      await s.page.click('#tip-install [data-tip-later]');
      await s.page.reload();
      await ready(s.page);
      assert.equal(await visible(s.page, '#tip-install'), false, 'again the same day');
      assert.equal(await visible(s.page, '#tip-welcome'), false);
      await s.page.evaluate(() => {
        const t = JSON.parse(localStorage.getItem('mp-tips'));
        localStorage.setItem('mp-tips', JSON.stringify({ ...t, shown: '2000-01-01' }));
      });
      await s.page.reload();
      await ready(s.page);
      assert.equal(await visible(s.page, '#tip-install'), true, 'not again the next day');
      // Closed for good: the visitor stays in the browser, and chooses what to see there.
      await s.page.click('#tip-install [data-tip-close]');
      assert.equal(await visible(s.page, '#tip-install'), false);
      assert.equal(await visible(s.page, '#tip-welcome'), true);
      await s.page.reload();
      await ready(s.page);
      assert.equal(await visible(s.page, '#tip-install'), false);
      assert.equal(await visible(s.page, '#tip-welcome'), true);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a new visitor on a phone is not told what is new', async () => {
    await t.site.mode('release=1');
    const s = await launch(t, IPHONE);
    try {
      await s.page.goto(`${t.site.url}/`);
      await ready(s.page);
      await s.page.waitForTimeout(300);
      assert.equal(await visible(s.page, '#tip-install'), true);
      assert.equal(await s.page.$eval('#news', (d) => d.open), false);
      assert.equal(await s.page.evaluate(() => localStorage.getItem('mp-news')), '999.0.0');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
      await t.site.mode();
    }
  });

  test('with a favourite already, nothing is said about favourites', async () => {
    const s = await launch(t);
    try {
      const id = await (async () => {
        await s.page.goto(`${t.site.url}/`);
        await ready(s.page);
        return s.page.locator('.canteen').first().getAttribute('data-id');
      })();
      await store(s.page, { mp: { v: 2, fav: [id] }, 'mp-tips': { done: ['welcome'], shown: '2000-01-01', which: 'welcome' } });
      await s.page.reload();
      await ready(s.page);
      await s.page.waitForTimeout(500);
      assert.equal(await s.page.locator('.tip-fav').count(), 0);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a phone is offered to add the site to the home screen, a computer is not', async () => {
    for (const [options, shown] of [[IPHONE, true], [IPHONE_CHROME, true], [ANDROID, true], [DESKTOP, false]]) {
      const s = await launch(t, options);
      await s.context.clock.setFixedTime(zurichAt('10:00')); // lunch shown
      try {
        await store(s.page, { mp: { v: 2 }, 'mp-tips': { done: ['welcome', 'fav'], shown: '', which: '' } });
        await s.page.goto(`${t.site.url}/`);
        await ready(s.page);
        assert.equal(await visible(s.page, '#tip-install'), shown);
        // A computer can't add the site to a home screen: that tip is done for good.
        assert.equal((await tips(s.page)).done.includes('install'), !shown);
        // The settings offer it in the same way, for the same reason.
        await s.page.evaluate(() => document.getElementById('open-settings').click());
        assert.equal(await visible(s.page, '#app-setting'), shown);
        if (!shown) continue;
        const card = await s.page.locator('#app-setting p').filter({ visible: true }).allInnerTexts();
        const say = new Map([[IPHONE, /^Safari deletes .* 7 days .* full screen/], [IPHONE_CHROME, /^Your browser deletes .* 7 days .* full screen/], [ANDROID, /^Add Mensaplan to your home screen\. It opens full screen/]]);
        assert.equal(card.length, 1);
        assert.match(card[0], say.get(options));
        assert.equal(await visible(s.page, '#app-setting .tip-icon'), true);
        await s.page.evaluate(() => document.getElementById('settings').close());
        // Every browser on an iPhone deletes what a site saved after 7 days; Android's don't.
        const why = await s.page.locator('#tip-install .tip-text').filter({ visible: true }).innerText();
        const want = new Map([[IPHONE, /^Safari deletes .* 7 days/], [IPHONE_CHROME, /^Your browser deletes .* 7 days/], [ANDROID, /^Add it to your home screen/]]);
        assert.match(why, want.get(options));
        // Where the browser can install the site itself (Chromium), the button opens its
        // own dialog; elsewhere the sheet that shows how. Which, is read as it's clicked: Chromium
        // may say it can install only after the page is ready.
        const prompt = await s.page.evaluate(() => {
          const button = document.querySelector('#tip-install [data-tip-install]');
          const browsers = !button.querySelector('[data-prompt]').hidden;
          button.click();
          return browsers;
        });
        if (!prompt) await s.page.waitForFunction(() => document.getElementById('install').open);
        assert.equal(await visible(s.page, '#tip-install'), false);
        assert.ok((await tips(s.page)).done.includes('install'));
        assert.equal((await tips(s.page)).shown, await s.page.evaluate(() => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(new Date())));
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });
});
