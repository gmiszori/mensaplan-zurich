// The keyboard's focus stays with what the visitor was doing when that moves or goes: a starred dish,
// a day picked, a starred dish removed from the list. A tap leaves no focus ring behind.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESKTOP, inEachBrowser, openSite, PHONE } from './helpers.mjs';

// The element with the focus: whether it has the ring, and what it is.
const focused = (page) => page.evaluate(() => {
  const el = document.activeElement;
  return { ring: el !== document.body && el.matches(':focus-visible'), is: el.id || el.value || el.className || el.tagName, star: el.matches('[data-star]') && el.closest('.dish').dataset.name };
});
const rings = (page) => page.locator(':focus-visible').count();

inEachBrowser((t) => {
  test('starring an open dish with the keyboard keeps the focus on its star', async () => {
    const s = await openSite(t, DESKTOP, '10:00');
    try {
      const { page } = s;
      const dish = page.locator('.canteen:not([hidden]) .dishes:not([hidden])').first().locator('.dish').nth(1);
      const name = await dish.getAttribute('data-name');
      await dish.locator('summary').focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('.dish details[open] [data-star]') && !document.querySelector('.dish details[open]').getAttribute('style'));
      await page.keyboard.press('Tab');
      while (!(await focused(page)).star) await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('.canteen:not([hidden]) .dishes:not([hidden]) > .dish').first().getAttribute('data-name'), name, 'it did not move');
      assert.equal((await focused(page)).star, name);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a day picked with the keyboard gives the focus back to the button, one tapped does not', async () => {
    const s = await openSite(t, PHONE, '10:00');
    try {
      const { page, days } = s;
      const picked = (day) => page.waitForFunction((d) => document.body.dataset.date === d && document.getElementById('when-panel').hidden
        && document.getElementById('canteens').getAnimations().length === 0, day);
      const opened = () => page.waitForSelector('#when.morphed', { state: 'attached' });
      await page.tap('#when');
      await opened();
      await page.tap(`.cal a[href="/?day=${days[1]}"]`);
      await picked(days[1]);
      assert.equal(await rings(page), 0);
      await page.focus('#when');
      for (const day of [days[2], days[2]]) { // the second time, the day shown
        await page.keyboard.press('Enter');
        await opened();
        await page.focus(`.cal a[href="/?day=${day}"]`);
        await page.keyboard.press('Enter');
        await picked(day);
        assert.equal((await focused(page)).is, 'when');
      }
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('removing a starred dish from the list leaves the others as they are, and the focus on the next', async () => {
    const s = await openSite(t, PHONE, '10:00');
    try {
      const { page } = s;
      const names = await page.$$eval('.dishes[data-meal="lunch"] .dish', (dishes) => dishes.slice(0, 4).map((d) => d.dataset.name));
      await page.evaluate((star) => localStorage.setItem('mp', JSON.stringify({ v: 3, star })), names);
      await page.reload();
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      await page.tap('#open-settings');
      await page.tap('#settings [data-open-page="star"]');
      const row = (name) => `#settings [data-setting="star"] button[value="${name}"]`;
      const next = () => page.$$eval('#settings [data-setting="star"] button', (rows) => rows.map((r) => r.querySelector('.star-next')?.innerText));
      await page.waitForFunction((n) => document.querySelectorAll('#settings .star-next').length === n, names.length);
      const before = await next();
      assert.ok(before.every((line) => /^Next: Today/.test(line)), JSON.stringify(before));
      await page.tap(row(names[0]));
      assert.deepEqual(await next(), before.slice(1));
      assert.equal(await rings(page), 0);

      await page.keyboard.press('Tab'); // from here on with the keyboard
      await page.focus(row(names[1]));
      await page.keyboard.press('Enter');
      assert.deepEqual((await focused(page)).is, names[2]);
      await page.keyboard.press('Enter');
      assert.deepEqual((await focused(page)).is, names[3]);
      await page.keyboard.press('Enter');
      assert.match((await focused(page)).is, /sheet-back/);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
