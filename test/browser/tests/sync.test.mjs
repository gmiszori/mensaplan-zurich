// Sync chains (sync.js): two devices, each a browser profile of its own, keep their settings the
// same through the server, which only sees them encrypted.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inEachBrowser, launch, PHONE, waitFor } from './helpers.mjs';

// Settings for a new profile, saved before the page loads.
const withSettings = (page, settings) => page.addInitScript((s) => {
  if (!localStorage.getItem('mp')) localStorage.setItem('mp', JSON.stringify(s));
}, settings);
const settingsOf = (s) => s.page.evaluate(() => JSON.parse(localStorage.getItem('mp') || '{}'));
const chainOf = (s) => s.page.evaluate(() => JSON.parse(localStorage.getItem('mp-sync') || 'null'));
const ready = (s) => s.page.waitForFunction(() => !document.documentElement.classList.contains('loading'));

async function openSyncPage(s) {
  await s.page.click('#open-settings');
  await s.page.click('[data-open-page="sync"]');
}

// The test site leaves the analytics out of its pages: puts them in, and counts how often a page
// loads their script, which is empty here.
async function withAnalytics(t, s) {
  const loads = { count: 0 };
  await s.context.route('https://static.cloudflareinsights.com/**', (r) => {
    loads.count += 1;
    return r.fulfill({ contentType: 'text/javascript', body: '' });
  });
  await s.context.route((url) => url.origin === t.site.url && url.pathname === '/', async (r) => {
    const response = await r.fetch();
    await r.fulfill({ response, body: (await response.text()).replace('<body ', '<body data-analytics="ab12" ') });
  });
  return loads;
}

inEachBrowser((t) => {
  test('a sync chain keeps the settings the same on two devices, encrypted', async () => {
    const a = await launch(t);
    const b = await launch(t);
    try {
      // Device A: vegan, one dish starred, dark theme; it creates the chain.
      await withSettings(a.page, { v: 2, diet: 'vegan', star: ['Alpha dish'], theme: 'dark' });
      await a.page.goto(`${t.site.url}/`);
      await ready(a);
      await openSyncPage(a);
      await a.page.click('#sync-start');
      await a.page.waitForSelector('[data-sync-view="on"]:not([hidden])', { timeout: 20000 });
      const chain = await chainOf(a);
      assert.equal(chain.rev, 1);
      const link = new URL(`/#sync=${chain.secret}`, t.site.url).href;

      // The QR code is the link, where the browser can read QR codes: Chromium on macOS can,
      // not on Linux (GitHub's runners), and WebKit can't.
      if (t.engine === 'chromium') {
        const png = (await a.page.locator('#sync-qr svg').screenshot()).toString('base64');
        const reader = await a.context.newPage();
        await reader.route('http://localhost:9/', (r) => r.fulfill({ contentType: 'text/html', body: '<html></html>' }));
        await reader.goto('http://localhost:9/');
        const read = await reader.evaluate(async (data) => {
          if (typeof BarcodeDetector !== 'function') return undefined; // can't read it here
          const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
          return (await new BarcodeDetector({ formats: ['qr_code'] }).detect(image))[0]?.rawValue ?? null;
        }, png);
        if (read !== undefined) assert.equal(read, link);
        await reader.close();
      }

      // Device B: vegetarian, another dish starred, light theme; it opens the link. The secret
      // leaves the address at once, and the settings ask whether to join.
      await withSettings(b.page, { v: 2, diet: 'vegetarian', star: ['Beta dish'], theme: 'light' });
      await b.page.goto(link);
      await ready(b);
      assert.equal(await b.page.evaluate(() => location.hash), '');
      await b.page.waitForSelector('[data-sync-view="join"]:not([hidden])');
      await b.page.click('#sync-join');
      await waitFor(b.page, () => JSON.parse(localStorage.getItem('mp-sync') || 'null')?.rev >= 2);
      // The chain's settings replace B's, the stars are combined, the theme stays B's own.
      let mine = await settingsOf(b);
      assert.equal(mine.diet, 'vegan');
      assert.deepEqual([...mine.star].sort(), ['Alpha dish', 'Beta dish']);
      assert.equal(mine.theme, 'light');
      assert.equal(await b.page.getAttribute('[data-setting="diet"] [value="vegan"]', 'aria-pressed'), 'true', 'the sheet shows the old diet');

      // A gets B's star at once, without opening the site again.
      await waitFor(a.page, () => JSON.parse(localStorage.getItem('mp') || '{}').star?.includes('Beta dish'));
      assert.equal((await settingsOf(a)).theme, 'dark');

      // B unstars A's dish and changes the price group; A follows.
      await b.page.evaluate(() => document.querySelector('#settings .sheet-page[data-page="sync"] .sheet-back')?.click());
      await b.page.click('[data-setting="price"] [value="staff"]');
      await b.page.click('[data-open-page="star"]');
      await b.page.click('[data-setting="star"] button[value="Alpha dish"]');
      await waitFor(a.page, () => {
        const s = JSON.parse(localStorage.getItem('mp') || '{}');
        return s.price === 'staff' && !s.star.includes('Alpha dish');
      });
      assert.deepEqual((await settingsOf(a)).star, ['Beta dish']);

      // What the server keeps is encrypted.
      const stored = await a.page.evaluate(async (secret) => {
        const raw = await crypto.subtle.importKey('raw', Uint8Array.from(atob(secret.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)), 'HKDF', false, ['deriveBits']);
        const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('mensaplan sync id') }, raw, 128));
        const id = [...bits].map((x) => x.toString(16).padStart(2, '0')).join('');
        return (await fetch('/api/sync/pull', { method: 'POST', body: JSON.stringify({ id }) })).text();
      }, chain.secret);
      assert.ok(stored.includes('"rev"') && !/vegan|Beta|staff/.test(stored), stored);

      // B disconnects: it keeps its settings but syncs no more; A goes on.
      await b.page.evaluate(() => document.querySelector('#settings .sheet-page:not([hidden]) .sheet-back')?.click());
      await b.page.click('[data-open-page="sync"]');
      await b.page.click('#sync-leave');
      assert.equal(await chainOf(b), null);
      assert.equal(await b.page.isVisible('[data-sync-view="off"]'), true);
      assert.equal((await settingsOf(b)).diet, 'vegan');
      await a.page.reload();
      await ready(a);
      assert.notEqual(await chainOf(a), null);
      assert.deepEqual([...a.errors, ...b.errors], []);
    } finally {
      await a.close();
      await b.close();
    }
  });

  test('a change shows on the other device at once, and the last one made wins', async () => {
    const a = await launch(t);
    const b = await launch(t);
    try {
      await a.page.goto(`${t.site.url}/`);
      await ready(a);
      await openSyncPage(a);
      await a.page.click('#sync-start');
      await a.page.waitForSelector('[data-sync-view="on"]:not([hidden])', { timeout: 20000 });
      const { secret } = await chainOf(a);
      // B's clock is an hour behind A's: its changes must win over A's earlier ones all the same.
      await b.context.clock.setFixedTime(Date.now() - 3600 * 1000);
      await b.page.goto(new URL(`/#sync=${secret}`, t.site.url).href);
      await ready(b);
      await b.page.click('#sync-join');
      await waitFor(b.page, () => JSON.parse(localStorage.getItem('mp-sync') || 'null')?.rev >= 1);
      for (const s of [a, b]) await s.page.evaluate(() => document.querySelector('#settings .sheet-page[data-page="sync"] .sheet-back')?.click());

      const choose = (s, diet) => s.page.click(`#settings [data-setting="diet"] [value="${diet}"]`);
      const shows = (s, diet) => s.page.waitForFunction((d) => document.querySelector(`#settings [data-setting="diet"] [value="${d}"]`).getAttribute('aria-pressed') === 'true'
        && [...document.querySelectorAll('.canteen:not([hidden]) .dishes:not([hidden]) > .dish:not([hidden])')].every((dish) => !d || dish.dataset.diet === 'vegan' || dish.dataset.diet === d), diet, { timeout: 3000 });
      await choose(a, 'vegan');
      await shows(b, 'vegan');
      await choose(b, 'vegetarian');
      await shows(a, 'vegetarian');
      // Back and forth within a second: the last tap counts, on both.
      for (const diet of ['vegan', '', 'vegan', 'vegetarian']) {
        await choose(a, diet);
        await a.page.waitForTimeout(350); // long enough for each to go out on its own
      }
      await shows(b, 'vegetarian');
      await b.page.waitForTimeout(700);
      assert.deepEqual([(await settingsOf(a)).diet, (await settingsOf(b)).diet], ['vegetarian', 'vegetarian']);

      // The Informatiker mode comes and goes on A without loading its page again.
      await a.page.evaluate(() => { window.samePage = true; });
      const brand = (text) => a.page.waitForFunction((t) => document.querySelector('.brand').innerText === t, text, { timeout: 3000 });
      const title = await a.page.locator('.brand').innerText();
      await b.page.evaluate(() => document.getElementById('settings').close());
      await b.page.keyboard.press('Escape');
      for (const [mode, text] of [['informatiker', 'MENSAPLAN_ZUERICH'], ['', title]]) {
        if (mode) await b.page.evaluate(() => { document.getElementById('cs-question').showModal(); document.getElementById('cs-yes').click(); });
        else await b.page.evaluate(() => document.getElementById('mode-switch').click());
        await brand(text);
      }
      assert.equal(await a.page.evaluate(() => window.samePage), true, 'the page was loaded again');

      // Starred on B, a dish is starred on A, though A already had others from this page view.
      for (const [from, to] of [[b, a], [a, b]]) {
        const star = from.page.locator('.canteen:not([hidden]) .dishes:not([hidden]) > .dish:not([hidden]):not([data-starred])').first();
        const name = await star.getAttribute('data-name');
        await from.page.evaluate((n) => {
          const dish = [...document.querySelectorAll('.dish')].find((d) => d.dataset.name === n);
          dish.querySelector('details').open = true;
        }, name);
        await from.page.evaluate(() => document.getElementById('settings').close());
        await from.page.evaluate((n) => {
          const dish = [...document.querySelectorAll('.dish')].find((d) => d.dataset.name === n);
          const details = dish.querySelector('details');
          details.open = false;
          details.querySelector('summary').click();
        }, name);
        await from.page.locator('.dish details[open] [data-star]').first().click();
        await waitFor(to.page, (n) => JSON.parse(localStorage.getItem('mp')).star?.includes(n), name, { timeout: 3000 });
      }
      assert.deepEqual([...a.errors, ...b.errors], []);
    } finally {
      await a.close();
      await b.close();
    }
  });

  test('a device out of view, or without a connection, catches up when it is back', async () => {
    const a = await launch(t);
    const b = await launch(t);
    try {
      await a.page.goto(`${t.site.url}/`);
      await ready(a);
      await openSyncPage(a);
      await a.page.click('#sync-start');
      await a.page.waitForSelector('[data-sync-view="on"]:not([hidden])', { timeout: 20000 });
      const { secret } = await chainOf(a);
      await b.page.goto(new URL(`/#sync=${secret}`, t.site.url).href);
      await ready(b);
      await b.page.click('#sync-join');
      await waitFor(b.page, () => JSON.parse(localStorage.getItem('mp-sync') || 'null')?.rev >= 1);
      for (const s of [a, b]) await s.page.evaluate(() => document.querySelector('#settings .sheet-page[data-page="sync"] .sheet-back')?.click());
      const view = (s, state) => s.page.evaluate((v) => {
        Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);
      const price = async (s) => (await settingsOf(s)).price;

      await view(b, 'hidden');
      await b.page.waitForTimeout(300);
      await a.page.click('#settings [data-setting="price"] [value="staff"]');
      await a.page.waitForTimeout(1000);
      assert.equal(await price(b), undefined, 'told while out of view');
      await view(b, 'visible');
      await waitFor(b.page, () => JSON.parse(localStorage.getItem('mp')).price === 'staff', null, { timeout: 3000 });

      // Both change something while B is offline: both changes stay.
      await b.context.setOffline(true);
      await b.page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await b.page.click('#settings [data-setting="price"] [value="external"]');
      await a.page.click('#settings [data-setting="diet"] [value="vegan"]');
      await a.page.waitForTimeout(1000);
      assert.equal(await price(a), 'staff');
      await b.context.setOffline(false);
      await b.page.evaluate(() => window.dispatchEvent(new Event('online')));
      for (const s of [a, b]) {
        await waitFor(s.page, () => {
          const { price, diet } = JSON.parse(localStorage.getItem('mp'));
          return price === 'external' && diet === 'vegan';
        }, null, { timeout: 15000 });
      }
      assert.deepEqual([...a.errors, ...b.errors], []);
    } finally {
      await a.close();
      await b.close();
    }
  });

  test('after a change that could not be sent, the sync page says so, and says synced once it was', async () => {
    const s = await launch(t, { ...PHONE, serviceWorkers: 'block' }); // WebKit's would answer past the route
    try {
      await s.page.goto(`${t.site.url}/`);
      await ready(s);
      await openSyncPage(s);
      await s.page.click('#sync-start');
      await s.page.waitForSelector('[data-sync-view="on"]:not([hidden])', { timeout: 20000 });
      const status = () => s.page.locator('#sync-status').innerText();
      assert.match(await status(), /^Synced \d/);
      await s.page.route('**/api/sync/**', (r) => r.fulfill({ status: 503, body: 'down' }));
      await s.page.click('#settings .sheet-page:not([hidden]) .sheet-back');
      const tried = s.page.waitForResponse('**/api/sync/push');
      await s.page.click('[data-setting="protein"]');
      await tried;
      await s.page.click('[data-open-page="sync"]');
      await s.page.waitForTimeout(300);
      assert.match(await status(), /^Couldn't sync/, 'when the page is opened again');
      await s.page.unroute('**/api/sync/**');
      await s.page.evaluate(() => window.dispatchEvent(new Event('online'))); // rather than wait for the next try
      await s.page.waitForFunction(() => /^Synced \d/.test(document.getElementById('sync-status').innerText), null, { timeout: 30000 });
      assert.deepEqual(s.errors.filter((e) => !e.includes('503')), []);
    } finally {
      await s.close();
    }
  });

  test('a change that is refused stays unsent, whatever else the server answers', async () => {
    const s = await launch(t, { ...PHONE, serviceWorkers: 'block' });
    try {
      await s.page.addInitScript(() => { Math.random = () => 0; }); // tried again after 2.5 s, then 5 s
      await s.page.goto(`${t.site.url}/`);
      await ready(s);
      await openSyncPage(s);
      await s.page.click('#sync-start');
      await s.page.waitForSelector('[data-sync-view="on"]:not([hidden])', { timeout: 20000 });
      const sent = [];
      await s.page.route('**/api/sync/push', (r) => {
        sent.push(Date.now());
        return r.fulfill({ status: 429, body: 'too many' });
      });
      // The server's answer when no other device changed anything, sooner than it gives it.
      await s.page.route('**/api/sync/wait', async (r) => {
        await new Promise((resolve) => setTimeout(resolve, 400));
        await r.fulfill({ status: 204 }).catch(() => {});
      });
      await s.page.evaluate(() => document.querySelector('[data-setting="protein"]').click());
      await s.page.waitForFunction(() => /^Couldn't sync/.test(document.getElementById('sync-status').innerText));
      await s.page.waitForTimeout(1200);
      assert.match(await s.page.locator('#sync-status').innerText(), /^Couldn't sync/);
      await s.page.waitForTimeout(5500);
      assert.equal(sent.length, 2, 'it is tried again ever more rarely');
      // Sent at last, it says so, also when a wait ends after that.
      await s.page.unroute('**/api/sync/push');
      await s.page.waitForFunction(() => /^Synced \d/.test(document.getElementById('sync-status').innerText), null, { timeout: 10000 });
      await s.page.waitForTimeout(1000);
      assert.match(await s.page.locator('#sync-status').innerText(), /^Synced \d/);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('filters that are no lists in the chain count as none', async () => {
    const a = await launch(t, { ...PHONE, serviceWorkers: 'block' });
    const b = await launch(t, { ...PHONE, serviceWorkers: 'block' });
    try {
      // Device A sends what no version of the site does.
      await a.page.route('**/static/app.js*', async (r) => {
        const response = await r.fetch();
        await r.fulfill({ response, body: (await response.text()).replace(/\}\)\(\);\s*$/, 'window.site = { settings, saveSettings };\n})();') });
      });
      await a.page.goto(`${t.site.url}/`);
      await ready(a);
      await openSyncPage(a);
      await a.page.click('#sync-start');
      await a.page.waitForSelector('[data-sync-view="on"]:not([hidden])', { timeout: 20000 });
      const { secret } = await chainOf(a);
      await withSettings(b.page, { v: 3, hide: ['nuts'], campuses: ['zentrum'] });
      await b.page.goto(new URL(`/#sync=${secret}`, t.site.url).href);
      await ready(b);
      await b.page.click('#sync-join');
      await waitFor(b.page, () => JSON.parse(localStorage.getItem('mp-sync') || 'null')?.rev >= 1);
      await a.page.evaluate(() => {
        Object.assign(window.site.settings, { hide: 'gluten', campuses: [5, 'zentrum', null], price: 'staff' });
        window.site.saveSettings();
      });
      await waitFor(b.page, () => JSON.parse(localStorage.getItem('mp')).price === 'staff');
      const { hide, campuses } = await settingsOf(b);
      assert.deepEqual([hide, campuses], [[], ['zentrum']]);
      // The filters still work.
      await b.page.evaluate(() => document.querySelector('#settings [data-setting="hide"] button[value="gluten"]').click());
      assert.deepEqual((await settingsOf(b)).hide, ['gluten']);
      assert.deepEqual(b.errors, []);
    } finally {
      await a.close();
      await b.close();
    }
  });

  test('the share button hands the sync link, and nothing else, to the share sheet', async () => {
    for (const canShare of [true, false]) {
      const s = await launch(t);
      try {
        await s.page.addInitScript((can) => {
          Object.defineProperty(navigator, 'share', { value: can ? async (data) => { window.shared = data; } : undefined, configurable: true });
        }, canShare);
        await s.page.goto(`${t.site.url}/`);
        await ready(s);
        await openSyncPage(s);
        await s.page.click('#sync-start');
        await s.page.waitForSelector('[data-sync-view="on"]:not([hidden])', { timeout: 20000 });
        assert.equal(await s.page.isVisible('#sync-share'), canShare);
        assert.equal(await s.page.isVisible('#sync-copy'), true);
        if (canShare) {
          assert.match(await s.page.getAttribute('#sync-share', 'aria-label'), /^(Share link|Link teilen)$/);
          // Right beside "Copy link", as tall.
          const [copy, share] = [await s.page.locator('#sync-copy').boundingBox(), await s.page.locator('#sync-share').boundingBox()];
          assert.ok(share.x > copy.x + copy.width && share.x - copy.x - copy.width < 20, JSON.stringify([copy, share]));
          assert.ok(Math.abs(copy.y - share.y) < 1 && Math.abs(copy.height - share.height) < 1, JSON.stringify([copy, share]));
          await s.page.click('#sync-share');
          const { secret } = await chainOf(s);
          assert.deepEqual(await waitFor(s.page, () => window.shared), { url: new URL(`/#sync=${secret}`, t.site.url).href });
        }
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  // Browsers keep the address a page was opened with, secret included, for every script on it.
  test('a page opened by a sync link loads no analytics', async () => {
    const s = await launch(t);
    try {
      const loads = await withAnalytics(t, s);
      await s.page.goto(`${t.site.url}/#sync=${'A'.repeat(43)}`);
      await ready(s);
      await s.page.waitForSelector('[data-sync-view="join"]:not([hidden])');
      assert.equal(await s.page.locator('script[data-cf-beacon]').count(), 0);
      assert.equal(loads.count, 0);
    } finally {
      await s.close();
    }
    // Any other page does.
    const other = await launch(t);
    try {
      const loads = await withAnalytics(t, other);
      await other.page.goto(`${t.site.url}/`);
      await ready(other);
      assert.equal(await other.page.locator('script[data-cf-beacon]').getAttribute('data-cf-beacon'), '{"token":"ab12"}');
      for (let i = 0; i < 50 && loads.count === 0; i++) await other.page.waitForTimeout(100);
      assert.equal(loads.count, 1);
    } finally {
      await other.close();
    }
  });

  test('a sync link pasted into the address of the open page asks whether to join', async () => {
    const s = await launch(t);
    try {
      await s.page.goto(`${t.site.url}/`);
      await ready(s);
      await s.page.evaluate((secret) => { location.hash = `sync=${secret}`; }, 'A'.repeat(43));
      await s.page.waitForSelector('[data-sync-view="join"]:not([hidden])');
      assert.equal(await s.page.evaluate(() => location.hash), '');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a broken link opens the menus all the same', async () => {
    const s = await launch(t);
    try {
      await s.page.goto(`${t.site.url}/#%E0%A4%A`);
      await ready(s);
      await s.page.waitForSelector('.canteen .dish:visible');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a pasted link that is no sync link is refused', async () => {
    const s = await launch(t);
    try {
      await s.page.goto(`${t.site.url}/`);
      await ready(s);
      await openSyncPage(s);
      await s.page.fill('#sync-link', 'https://example.com/#sync=nope');
      await s.page.click('#sync-join-pasted');
      assert.equal(await s.page.isVisible('#sync-error'), true);
      assert.equal(await chainOf(s), null);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
