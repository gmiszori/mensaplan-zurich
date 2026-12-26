// The anonymous usage report (sendStats in app.js): once a day per browser, only whether
// features are on, never their contents, and none at all when the visitor turned it off or the
// browser asks sites not to track.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESKTOP, PHONE, inEachBrowser, launch } from './helpers.mjs';

// The report goes out a few seconds after the menus are up (STATS_DELAY in app.js).
const afterReport = () => new Promise((resolve) => setTimeout(resolve, 4500));

// Settings for a new profile, saved before the page loads.
const withSettings = (page, settings) => page.addInitScript((s) => {
  if (!localStorage.getItem('mp')) localStorage.setItem('mp', JSON.stringify(s));
}, settings);

inEachBrowser((t) => {
  test('one report a day, saying which features are on but not what is chosen in them', async () => {
    const s = await launch(t);
    try {
      await t.site.stats(); // start empty
      await withSettings(s.page, { v: 2, hide: ['gluten', 'milk'], diet: 'vegan', star: ['Secret pasta'], open: true });
      await s.page.goto(`${t.site.url}/`);
      assert.equal(await s.page.getAttribute('[data-setting="stats"]', 'aria-checked'), 'true', 'the setting is on until turned off');
      await afterReport();
      const first = await t.site.stats();
      assert.equal(first.counted.length, 1, JSON.stringify(first));
      const report = first.counted[0];
      assert.equal(report.diet, 'vegan');
      assert.equal(report.allergens, 'yes');
      assert.equal(report.stars, '1');
      assert.equal(report.favourites, '0');
      assert.equal(report.open, 'yes');
      assert.equal(report.app, 'no');
      assert.equal(report.informatiker, 'no');
      assert.ok(!first.posted.some((body) => /gluten|milk|Secret/.test(body)), `a report names what was chosen: ${first.posted}`);

      await s.page.reload();
      await afterReport();
      assert.deepEqual((await t.site.stats()).posted, [], 'a second report on the same day');

      // The next day, with the Informatiker mode on.
      await s.page.evaluate(() => {
        localStorage.setItem('mp', JSON.stringify({ ...JSON.parse(localStorage.getItem('mp')), mode: 'informatiker' }));
        localStorage.removeItem('mp-stats');
      });
      await s.page.reload();
      await afterReport();
      assert.deepEqual((await t.site.stats()).counted.map((r) => r.informatiker), ['yes']);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('the next report says how often a few things were done, and where in the script an error happened', async () => {
    const s = await launch(t);
    try {
      await t.site.stats();
      await withSettings(s.page, { v: 2, protein: true });
      await s.page.goto(`${t.site.url}/`);
      await afterReport();
      const first = (await t.site.stats()).counted;
      assert.equal(first.length, 1);
      assert.deepEqual([first[0].protein, first[0].hideNutrition, first[0].news, first[0].weeks, first[0].errors, first[0].error], ['yes', 'no', 'yes', '0', '0', '']);

      // Three weeks opened, the last of them with an error in the site's script.
      const name = s.page.locator('.canteen:not([hidden]) .canteen-name').first();
      for (let i = 0; i < 2; i++) {
        await name.click();
        await s.page.waitForFunction(() => document.getElementById('week').open);
        await s.page.keyboard.press('Escape');
        await s.page.waitForFunction(() => !document.getElementById('week').open);
      }
      await s.page.evaluate(() => { HTMLDialogElement.prototype.showModal = () => { throw new Error('broken on purpose'); }; });
      await name.click();
      await s.page.waitForFunction(() => JSON.parse(localStorage.getItem('mp-counts') || '{}').errors === 1);
      const counts = await s.page.evaluate(() => JSON.parse(localStorage.getItem('mp-counts')));
      assert.equal(counts.weeks, 3);
      assert.match(counts.error, /^[a-z]+:\d+$/);
      assert.ok(!JSON.stringify(counts).includes('purpose'), 'the message was kept');

      // The next day's report: the counts and the place, which the server knows.
      await s.page.evaluate(() => localStorage.removeItem('mp-stats'));
      await s.page.reload();
      await afterReport();
      const { counted, posted } = await t.site.stats();
      assert.deepEqual([counted[0].weeks, counted[0].errors, counted[0].error], ['3-5', '1', counts.error]);
      assert.ok(!posted.some((body) => body.includes('purpose')), 'the message was sent');
      // Sent, so counted afresh.
      assert.equal(await s.page.evaluate(() => localStorage.getItem('mp-counts')), '{}');
      assert.deepEqual(s.errors, ['broken on purpose']);
    } finally {
      await s.close();
    }
  });

  test('the report says whether dishes are sorted by goals, never by which', async () => {
    for (const [goals, want] of [[['salt', 'sugar'], 'yes'], [[], 'no']]) {
      const s = await launch(t);
      try {
        await t.site.stats();
        await withSettings(s.page, { v: 3, goals });
        await s.page.goto(`${t.site.url}/`);
        await afterReport();
        const { counted, posted } = await t.site.stats();
        assert.deepEqual(counted.map((r) => r.goals), [want]);
        assert.ok(!posted.some((body) => /salt|sugar/.test(body)), 'the goals were sent');
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('the report tells a phone from a computer by its screen', async () => {
    const [width, height] = [PHONE.viewport.width, PHONE.viewport.height];
    for (const [name, device, screen, angle, want] of [
      ['a phone', PHONE, { width, height }, 0, 'phone'],
      ['an iPhone SE', PHONE, { width: 375, height: 667 }, 0, 'phone'],
      ['an iPhone held sideways, its screen still upright', PHONE, { width, height }, 90, 'phone'],
      ['another phone held sideways', PHONE, { width: height, height: width }, 90, 'phone'],
      ['a computer', DESKTOP, { width: 1920, height: 1080 }, 0, 'computer'],
      ['a small window on a computer', PHONE, { width: 1920, height: 1080 }, 0, 'computer'],
      ['a tablet', PHONE, { width: 820, height: 1180 }, 0, 'computer'],
    ]) {
      const s = await launch(t, { ...device, screen });
      try {
        await t.site.stats();
        await s.page.addInitScript((values) => {
          for (const [key, value] of Object.entries(values)) Object.defineProperty(Screen.prototype, key, { get: () => value });
        }, { ...screen, orientation: { angle } });
        await s.page.goto(`${t.site.url}/`);
        await afterReport();
        assert.deepEqual((await t.site.stats()).counted.map((r) => r.device), [want], name);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('no report once the setting is turned off', async () => {
    const s = await launch(t);
    try {
      await t.site.stats();
      // Turned off on the first visit, before the report goes out.
      await s.page.goto(`${t.site.url}/`);
      await s.page.evaluate(() => document.querySelector('[data-setting="stats"]').click());
      assert.equal(await s.page.getAttribute('[data-setting="stats"]', 'aria-checked'), 'false');
      assert.equal(await s.page.evaluate(() => JSON.parse(localStorage.getItem('mp')).stats), false);
      await afterReport();
      assert.deepEqual((await t.site.stats()).posted, [], 'a report although turned off');
      // And it stays off on the next visit.
      await s.page.reload();
      assert.equal(await s.page.getAttribute('[data-setting="stats"]', 'aria-checked'), 'false');
      await afterReport();
      assert.deepEqual((await t.site.stats()).posted, []);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('no report when the browser asks sites not to track (Global Privacy Control)', async () => {
    const s = await launch(t);
    try {
      await t.site.stats();
      await s.page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true }));
      await s.page.goto(`${t.site.url}/`);
      await afterReport();
      assert.deepEqual((await t.site.stats()).posted, []);
      // Nor is anything counted for one.
      await s.page.locator('.canteen:not([hidden]) .canteen-name').first().click();
      await s.page.waitForFunction(() => document.getElementById('week').open);
      assert.equal(await s.page.evaluate(() => localStorage.getItem('mp-counts')), null);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
