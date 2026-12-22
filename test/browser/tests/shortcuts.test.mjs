// The app's shortcuts on the home screen (manifest.json): lunch, dinner and tomorrow, also
// offline, through the worker.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inEachBrowser, openSite } from './helpers.mjs';

const shown = async (page) => {
  await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
  return page.evaluate(() => ({
    day: document.body.dataset.date,
    meal: document.querySelector('[data-meal-button][aria-pressed="true"]')?.dataset.mealButton,
  }));
};

inEachBrowser((t) => {
  test('the shortcuts open lunch, dinner and tomorrow, online and offline', async () => {
    const s = await openSite(t);
    try {
      const { page } = s;
      const manifest = await (await fetch(`${t.site.url}/static/manifest.json`)).json();
      const urls = manifest.shortcuts.map((shortcut) => shortcut.url);
      assert.deepEqual(urls, ['/?meal=lunch', '/?meal=dinner', '/?day=tomorrow']);
      for (const offline of [false, true]) {
        await s.context.setOffline(offline);
        await page.goto(`${t.site.url}/?meal=dinner`);
        assert.deepEqual(await shown(page), { day: s.days[0], meal: 'dinner' }, `dinner, offline: ${offline}`);
        await page.goto(`${t.site.url}/?meal=lunch`);
        assert.deepEqual(await shown(page), { day: s.days[0], meal: 'lunch' }, `lunch, offline: ${offline}`);
        await page.goto(`${t.site.url}/?day=tomorrow`);
        assert.equal((await shown(page)).day, s.days[1], `tomorrow, offline: ${offline}`);
        assert.equal(new URL(page.url()).searchParams.get('day'), s.days[1]);
      }
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
