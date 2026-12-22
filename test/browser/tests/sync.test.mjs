// Sync chains (sync.js): two devices, each a browser profile of its own, keep their settings the
// same through the server, which only sees them encrypted.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inEachBrowser, launch, waitFor } from './helpers.mjs';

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

      // A gets B's star when it opens the site again.
      await a.page.reload();
      await waitFor(a.page, () => JSON.parse(localStorage.getItem('mp') || '{}').star?.includes('Beta dish'));
      assert.equal((await settingsOf(a)).theme, 'dark');

      // B unstars A's dish and changes the price group; A follows.
      await b.page.evaluate(() => document.querySelector('#settings .sheet-page[data-page="sync"] .sheet-back')?.click());
      await b.page.click('[data-setting="price"] [value="staff"]');
      await b.page.click('[data-open-page="star"]');
      await b.page.click('[data-setting="star"] button[value="Alpha dish"]');
      await waitFor(b.page, () => JSON.parse(localStorage.getItem('mp-sync')).rev >= 3);
      await a.page.reload();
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
