// What's new (news.js): after an update, a window lists the new features since the last visit;
// the settings list every change (the changelog).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESKTOP, inEachBrowser, launch } from './helpers.mjs';

const ready = (page) => page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
const store = (page, items) => page.addInitScript((i) => {
  if (sessionStorage.getItem('seeded')) return;
  sessionStorage.setItem('seeded', '1');
  for (const [key, value] of Object.entries(i)) localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
}, items);
const newsOpen = (page) => page.$eval('#news', (d) => d.open);
const seen = (page) => page.evaluate(() => localStorage.getItem('mp-news'));
// The highlights the changelog lists after a release.
const highlightsAfter = (page, version) => page.$$eval('#settings .change[data-version]', (changes, v) => {
  const n = (s) => s.split('.').map(Number);
  const after = (a, b) => n(a)[0] - n(b)[0] || n(a)[1] - n(b)[1] || n(a)[2] - n(b)[2];
  return changes.filter((c) => after(c.dataset.version, v) > 0)
    .flatMap((c) => [...c.querySelectorAll('li[data-highlight]')].map((li) => (li.querySelector('[lang="en"]') || li).textContent));
}, version);
const listed = (page) => page.$$eval('#news .news-list > li', (items) => items.map((li) => (li.querySelector('[lang="en"]') || li).textContent));

inEachBrowser((t) => {
  test('a visitor from before the update is told what is new, once', async () => {
    await t.site.mode('release=1');
    const s = await launch(t, DESKTOP);
    try {
      await store(s.page, { mp: { v: 2, diet: 'vegetarian' } });
      await s.page.goto(`${t.site.url}/`);
      await ready(s.page);
      await s.page.waitForFunction(() => document.getElementById('news').open);
      const want = await highlightsAfter(s.page, '1.3.0');
      assert.ok(want.length > 0);
      assert.deepEqual(await listed(s.page), want);
      assert.equal(await seen(s.page), '999.0.0');
      await s.page.click('#news-ok');
      await s.page.waitForFunction(() => !document.getElementById('news').open);
      await s.page.reload();
      await ready(s.page);
      await s.page.waitForTimeout(300);
      assert.equal(await newsOpen(s.page), false, 'not again');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
      await t.site.mode();
    }
  });

  test('only the features since the release last seen, and the changelog has them all', async () => {
    await t.site.mode('release=1');
    const s = await launch(t, DESKTOP);
    try {
      const releases = await (async () => {
        await s.page.goto(`${t.site.url}/`);
        return s.page.$$eval('#settings .change[data-version]', (changes) => changes.map((c) => c.dataset.version));
      })();
      assert.ok(releases.length > 0);
      // Seen the newest real release: nothing new since.
      await s.page.evaluate((v) => { localStorage.setItem('mp', '{"v":2}'); localStorage.setItem('mp-news', v); }, releases[0]);
      await s.page.reload();
      await ready(s.page);
      await s.page.waitForTimeout(300);
      assert.equal(await newsOpen(s.page), false);
      assert.equal(await seen(s.page), '999.0.0');
      // "All changes" opens the changelog in the settings.
      await s.page.evaluate(() => localStorage.setItem('mp-news', '1.3.0'));
      await s.page.reload();
      await ready(s.page);
      await s.page.waitForFunction(() => document.getElementById('news').open);
      await s.page.click('#news-all');
      await s.page.waitForFunction(() => document.getElementById('settings').open);
      assert.equal(await s.page.isVisible('#settings [data-page="changes"]'), true);
      assert.equal(await s.page.locator('#settings [data-page="changes"] .change').count(), releases.length);
      // A card for each big release, the newest open; the small updates since are folded away in it.
      const cards = s.page.locator('.release');
      const bigs = releases.filter((v) => v.endsWith('.0'));
      assert.equal(await cards.count(), bigs.length);
      assert.deepEqual(await cards.evaluateAll((all) => all.map((c) => c.open)), bigs.map((_, i) => i === 0));
      assert.deepEqual(await cards.evaluateAll((all) => all.map((c) => c.querySelector('.change').dataset.version)), bigs);
      assert.match(await cards.last().locator('summary').first().innerText(), /^1\.0 · The first release\s+30 October 2026$/);
      // A new big release has none yet: then they are in the one before, still closed.
      const withUpdates = cards.filter({ has: s.page.locator('.updates') }).first();
      if (!await withUpdates.evaluate((card) => card.open)) await withUpdates.locator('summary').first().click();
      const updates = withUpdates.locator('.updates');
      const small = await updates.locator('.change').evaluateAll((all) => all.map((c) => c.dataset.version));
      assert.deepEqual(small, releases.filter((v) => !v.endsWith('.0') && v.startsWith(small[0].replace(/\d+$/, ''))).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })));
      assert.equal(await updates.locator('.change').first().isVisible(), false);
      await updates.locator('summary').click();
      assert.equal(await updates.locator('.change').first().isVisible(), true);
      assert.equal(await updates.locator('.change').first().innerText().then((text) => /20\d\d/.test(text)), false, 'a small update shows its date');
      await cards.last().locator('summary').first().click();
      assert.equal(await cards.last().locator('.change').isVisible(), true);
      // Back on the main page, its row names the release.
      await s.page.click('#settings [data-page="changes"] .sheet-back');
      assert.equal((await s.page.textContent('#settings [data-open-page="changes"] .nav-value')).trim(), '999.0.0');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
      await t.site.mode();
    }
  });

  test('a new visitor, a visitor who turned it off, and a shared dish are not told', async () => {
    await t.site.mode('release=1');
    try {
      // New: welcomed, not told; the release counts as seen.
      let s = await launch(t, DESKTOP);
      try {
        await s.page.goto(`${t.site.url}/`);
        await ready(s.page);
        await s.page.waitForTimeout(300);
        assert.equal(await newsOpen(s.page), false);
        assert.equal(await seen(s.page), '999.0.0');
      } finally {
        await s.close();
      }
      // Turned off in the settings (on until then).
      s = await launch(t, DESKTOP);
      try {
        await store(s.page, { mp: { v: 2 }, 'mp-news': '1.3.0' });
        await s.page.goto(`${t.site.url}/`);
        await ready(s.page);
        await s.page.waitForFunction(() => document.getElementById('news').open);
        await s.page.click('#close-news');
        await s.page.click('#open-settings');
        assert.equal(await s.page.getAttribute('#settings [data-setting="news"]', 'aria-checked'), 'true');
        await s.page.click('#settings [data-setting="news"]');
        assert.equal((await s.page.evaluate(() => JSON.parse(localStorage.getItem('mp')))).news, false);
        await s.page.evaluate(() => localStorage.setItem('mp-news', '1.3.0'));
        await s.page.reload();
        await ready(s.page);
        await s.page.waitForTimeout(300);
        assert.equal(await newsOpen(s.page), false);
        assert.equal(await seen(s.page), '999.0.0', 'still seen');
      } finally {
        await s.close();
      }
      // A shared dish: next time.
      s = await launch(t, DESKTOP);
      try {
        await store(s.page, { mp: { v: 2 }, 'mp-news': '1.3.0' });
        await s.page.goto(`${t.site.url}/?dish=00000000`);
        await ready(s.page);
        await s.page.waitForTimeout(300);
        assert.equal(await newsOpen(s.page), false);
        assert.equal(await seen(s.page), '1.3.0');
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    } finally {
      await t.site.mode();
    }
  });

  test('pages of no release say nothing', async () => {
    const s = await launch(t, DESKTOP);
    try {
      await store(s.page, { mp: { v: 2 }, 'mp-news': '1.3.0' });
      await s.page.goto(`${t.site.url}/`);
      await ready(s.page);
      await s.page.waitForTimeout(300);
      assert.equal(await newsOpen(s.page), false);
      assert.equal(await seen(s.page), '1.3.0');
    } finally {
      await s.close();
    }
  });
});
