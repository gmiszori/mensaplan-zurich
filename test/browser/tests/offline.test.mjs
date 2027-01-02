// Being offline as a state of its own (the connection in sw.js and app.js): noticed also when
// the device doesn't say so (iPhones in flight mode keep requests waiting instead), shown for
// as long as it lasts, and nothing waits for the network meanwhile. The test site's hang mode
// plays flight mode.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { connection, forgetPhotos, inEachBrowser, launch, noticeShown, openSite, switchTo, waitFor } from './helpers.mjs';

inEachBrowser((t) => {
  test('the footer says when the menus were last fetched, also on a saved page whose menus stayed the same', async () => {
    const s = await openSite(t);
    try {
      const says = (text) => waitFor(s.page, (text) => document.querySelector('.footer-inner > span').innerText.trim() === text, `Menus last updated: ${text}`);
      await waitFor(s.page, () => Boolean(navigator.serviceWorker.controller));
      const hash = await s.page.evaluate(() => document.body.dataset.hash);
      // 11:00 and 12:05 in Zurich on 24 December 2026.
      await t.site.fetched(1798106400);
      // Coming back to the page asks the server.
      await s.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await says('24.12.2026 11:00');
      await t.site.fetched(1798110300);
      await s.page.reload();
      await says('24.12.2026 12:05');
      assert.equal(await s.page.evaluate(() => document.body.dataset.hash), hash, 'the menus changed');
      // Another day, and back.
      const [today, other] = await s.page.$$eval('.cal a[href^="/?day="]', (links) => [document.body.dataset.date,
        links.map((a) => new URL(a.href).searchParams.get('day')).find((day) => day > document.body.dataset.date)]);
      for (const day of [other, today]) {
        await switchTo(s.page, day);
        await says('24.12.2026 12:05');
      }
    } finally {
      await t.site.fetched(Math.floor(Date.now() / 1000));
      await s.close();
    }
  });

  test('offline is noticed with the app open, the notice stays across switches, and goes once back', async () => {
    const s = await openSite(t);
    try {
      // Flight mode on, nothing tapped: noticed by the next check of the server (every 10 s,
      // given up after 3 s).
      await t.site.mode('hang=1');
      await s.page.waitForFunction(() => !document.getElementById('offline').hidden, null, { timeout: 15000 });
      await waitFor(s.page, async () => (await new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = (e) => resolve(e.data);
        navigator.serviceWorker.controller.postMessage({ connection: true }, [channel.port2]);
      })) === 'offline', null, { timeout: 6000, polling: 250 });

      // Switching on: the notice never goes, and the days come at once.
      await s.page.evaluate(() => {
        window.noticeHidden = false;
        new MutationObserver(() => { if (document.getElementById('offline').hidden) window.noticeHidden = true; })
          .observe(document.getElementById('offline'), { attributes: true, attributeFilter: ['hidden'] });
      });
      for (const day of [s.days[2], s.days[0]]) {
        const switched = await switchTo(s.page, day);
        assert.equal(switched.skeletons, false, `placeholders switching to ${day}`);
        assert.ok(switched.ms < 1000, `switching to ${day} took ${Math.round(switched.ms)} ms`);
      }
      assert.equal(await s.page.evaluate(() => window.noticeHidden), false, 'the notice went while offline');
      assert.equal(await noticeShown(s.page), true);

      // Back online: noticed within the next check (every 10 s), the notice goes, every day is back.
      await t.site.mode();
      await s.page.waitForFunction(() => document.getElementById('offline').hidden
        && document.querySelectorAll('.cal a.unsaved').length === 0, null, { timeout: 15000 });
      assert.equal(await connection(s.page), 'online');
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('offline, a day whose photos weren\'t saved shows at once, without them', async () => {
    const s = await openSite(t);
    try {
      await forgetPhotos(s.page, s.days[1]);
      await t.site.mode('hang=1');
      const page = await s.reopen(); // the app reopened in flight mode
      await page.goto(`${t.site.url}/`);
      await waitFor(page, async () => (await new Promise((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = (e) => resolve(e.data);
        navigator.serviceWorker.controller.postMessage({ connection: true }, [channel.port2]);
      })) === 'offline', null, { timeout: 6000, polling: 250 });
      const switched = await switchTo(page, s.days[1]);
      assert.equal(switched.skeletons, false, 'the placeholders showed');
      assert.ok(switched.ms < 1000, `took ${Math.round(switched.ms)} ms`);
      assert.equal(await noticeShown(page), true);
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('reopening the app offline, the menus don\'t wait long for photos that weren\'t saved', async () => {
    const s = await openSite(t);
    try {
      await forgetPhotos(s.page, s.days[0]);
      await t.site.mode('hang=1');
      const page = await s.reopen(); // the connection isn't known yet
      const start = Date.now();
      const opened = page.goto(`${t.site.url}/?day=${s.days[0]}`, { waitUntil: 'commit' });
      await page.waitForFunction(() => document.body?.dataset.saved && !document.documentElement.classList.contains('loading'), null, { timeout: 10000, polling: 50 });
      const ms = Date.now() - start;
      await opened;
      assert.ok(ms < 2500, `the menus took ${ms} ms`);
      await page.waitForFunction(() => !document.getElementById('offline').hidden, null, { timeout: 2000 });
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('a dish that has the address of a file in its description does not keep its day from being saved', async () => {
    // Between the browser and the test site, to change the pages also for the offline worker.
    const proxy = createServer(async (request, answer) => {
      const response = await fetch(t.site.url + request.url, { headers: { 'X-Mensaplan-Page': request.headers['x-mensaplan-page'] ?? '' }, redirect: 'manual' });
      let data = Buffer.from(await response.arrayBuffer());
      if (request.url.startsWith('/?') || request.url === '/') data = Buffer.from(String(data).replaceAll('With a side of test data', 'See /static/not-there.png for more'));
      answer.writeHead(response.status, Object.fromEntries([...response.headers].filter(([name]) => !/^(content-(encoding|length)|transfer-encoding|connection|date)$/.test(name))));
      answer.end(data);
    });
    await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const s = await launch(t);
    try {
      const { page } = s;
      await page.goto(`http://127.0.0.1:${proxy.address().port}/`);
      assert.match(await page.locator('.dish-desc').first().textContent(), /not-there/);
      const days = await page.$$eval('.cal a[data-day-link]', (links) => links.length);
      await waitFor(page, async (n) => (await (await caches.open('mp-pages')).keys()).length === n, days);
      // With all that the page links to.
      const missing = await page.evaluate(async () => {
        const linked = [...document.querySelectorAll('link[href^="/static/"]:not([rel="apple-touch-startup-image"]), script[src^="/static/"]')].map((el) => el.href || el.src);
        const saved = await Promise.all(linked.map((url) => caches.match(url)));
        return linked.length < 5 ? linked : linked.filter((_, i) => !saved[i]);
      });
      assert.deepEqual(missing, []);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
      proxy.close();
      proxy.closeAllConnections();
    }
  });

  test('on a slow connection, a day that did not come can be picked again', async () => {
    const s = await openSite(t);
    try {
      const { page, days } = s;
      await page.evaluate(async (day) => (await caches.open('mp-pages')).delete(new URL(`/?day=${day}`, location.href).href), days[3]);
      await t.site.mode('pagedelay=4000'); // longer than the offline worker waits
      await page.click('#when');
      await page.waitForSelector('#when.morphed', { state: 'attached' });
      const link = `.cal a[href="/?day=${days[3]}"]`;
      await page.click(link);
      await page.waitForFunction((l) => document.querySelector(l).getAttribute('aria-current') === 'page', link);
      // It didn't come: the day shown stays.
      await page.waitForFunction((l) => document.querySelector(l).getAttribute('aria-current') === null, link);
      assert.equal(await page.evaluate(() => document.body.dataset.date), days[0]);
      assert.equal(await noticeShown(page), false);
      assert.equal(await page.locator('.cal a.unsaved').count(), 0);
      await t.site.mode();
      await switchTo(page, days[3]);
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  // As in the browsers within other apps on iPhones.
  test('without service workers, the days switch, and the connection is noticed all the same', async () => {
    const s = await launch(t);
    try {
      const { page } = s;
      await s.context.addInitScript(() => {
        delete Navigator.prototype.serviceWorker;
        localStorage.setItem('mp-tips', JSON.stringify({ done: ['welcome', 'fav', 'install'], shown: '', which: '' }));
      });
      await page.goto(`${t.site.url}/`);
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      assert.equal(await page.evaluate(() => 'serviceWorker' in navigator), false);
      const days = await page.$$eval('.cal a[data-day-link]', (links) => links.map((a) => new URL(a.href).searchParams.get('day')));
      const visible = () => page.$eval('#canteens', (grid) => getComputedStyle(grid).opacity);
      await switchTo(page, days[1]);
      assert.equal(await visible(), '1', 'the menus stayed faded out');

      // The connection goes, without the device saying so: a day picked doesn't come.
      await t.site.mode('down=1');
      await page.click('#when');
      await page.waitForSelector('#when.morphed', { state: 'attached' });
      await page.click(`.cal a[href="/?day=${days[2]}"]`);
      await page.waitForFunction(() => !document.getElementById('offline').hidden);
      assert.equal(await page.evaluate(() => document.body.dataset.date), days[1]);
      assert.equal(await visible(), '1');
      // Back: noticed within the next check.
      await t.site.mode();
      await page.waitForFunction(() => document.getElementById('offline').hidden
        && document.querySelectorAll('.cal a.unsaved').length === 0, null, { timeout: 15000 });
      await switchTo(page, days[2]);
      assert.equal(await visible(), '1');

      // New menus come into the page here too.
      await page.evaluate(() => { window.samePage = true; });
      await t.site.change(days[2]);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await waitFor(page, () => [...document.querySelectorAll('.name-text')].some((n) => n.textContent.endsWith('(changed)')));
      assert.equal(await page.evaluate(() => window.samePage), true);
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  // As with "Block all cookies": reading localStorage throws.
  test('with all site data blocked, the menus show and the settings work until the page closes', async () => {
    const s = await launch(t, { isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    await t.site.mode('release=1'); // with what's new to tell
    try {
      const { page } = s;
      await s.context.addInitScript(() => {
        Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Access is denied for this document.', 'SecurityError'); } });
      });
      await page.goto(`${t.site.url}/`);
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'), null, { timeout: 3000 });
      assert.equal(await page.locator('.dishes:not([hidden])[data-meal="lunch"]').count() > 0
        && await page.locator('.dishes:not([hidden])[data-meal="dinner"]').count() > 0, false, 'lunch and dinner at once');
      assert.equal(await page.locator('.canteen:not([hidden]) [data-status]:not([hidden])').count(), 4);
      assert.equal(await page.locator('.tip:not([hidden])').count(), 0, 'a tip that would show on every visit');
      assert.equal(await page.locator('dialog[open]').count(), 0, "what's new, on every visit");
      await page.click('#open-settings');
      await page.click('[data-setting="diet"] button[value="vegan"]');
      assert.deepEqual(await page.$$eval('.dish', (dishes) => [...new Set(dishes.filter((d) => !d.hidden).map((d) => d.dataset.diet))]), ['vegan']);
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('opened offline with no saved day left, the site says so, and opens once back', async () => {
    const s = await openSite(t);
    try {
      let { page } = s;
      // As after some weeks: every saved day has passed.
      await waitFor(page, async () => Boolean(await (await caches.open('mp-offline')).match('/offline')));
      await page.goto('about:blank');
      await page.goto(`${t.site.url}/offline`); // a page that saves nothing
      await page.evaluate(async () => { for (const name of ['mp-pages', 'mp-past', 'mp-photos']) await caches.delete(name); });
      for (const mode of ['down=1', 'hang=1']) {
        await t.site.mode(mode);
        page = await s.reopen();
        await page.goto(`${t.site.url}/`, { timeout: 20000 });
        assert.equal(await page.locator('h1').innerText(), "You're offline.", mode);
        assert.match(await page.locator('main p').innerText(), /No menus are saved/);
        // In the site's own look.
        assert.equal(await page.$eval('.chip', (chip) => getComputedStyle(chip).borderTopLeftRadius !== '0px'), true);
      }
      await t.site.mode();
      await page.click('main .chip');
      await page.waitForFunction(() => document.querySelectorAll('.canteen').length > 0);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });
});
