// The hidden Informatiker mode: the way in (three taps on the label of a canteen open for 42 more
// minutes, then "Yes"),
// what it changes, and the dish photos as ASCII art the server draws.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inEachBrowser, launch, openSite, waitFor, zurichAt, zurichToday } from './helpers.mjs';

const setMode = (page, mode) => page.evaluate((m) => {
  const settings = JSON.parse(localStorage.getItem('mp') || '{}');
  if (m) settings.mode = m;
  else delete settings.mode;
  localStorage.setItem('mp', JSON.stringify(settings));
}, mode);

// The thumbnails on the first screen, each with whether it has loaded.
const firstThumbs = (page) => page.$$eval('.thumb', (imgs) => imgs
  .filter((img) => img.getBoundingClientRect().top < innerHeight && img.offsetParent)
  .map((img) => ({ src: img.getAttribute('src'), loaded: img.complete && img.naturalWidth > 0 })));

// Three taps in a row on the label of the first canteen open now.
async function tapThrice(page) {
  const label = page.locator('.status.open').first();
  for (let i = 0; i < 3; i++) await label.tap();
}

inEachBrowser((t) => {
  test('three taps on the label of a canteen open for 42 more minutes ask; "No" does nothing, "Yes" turns the mode on', async () => {
    const s = await launch(t, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'de-CH' });
    try {
      const asked = () => s.page.evaluate(() => document.getElementById('cs-question').open);
      const modeOn = () => s.page.evaluate(() => document.documentElement.dataset.mode === 'informatiker');

      // The test site's canteens close at 14:00. A minute too early or too late, or 1h 42
      // before, nothing happens.
      for (const [clock, left] of [['12:18', '1h 42'], ['13:17', '43 min'], ['13:19', '41 min'], ['13:18', '42 min']]) {
        await s.context.clock.setFixedTime(zurichAt(clock));
        await s.page.goto(`${t.site.url}/`);
        await s.page.waitForSelector('.status.open');
        assert.equal(await s.page.locator('.status.open').first().innerText(), `Offen · ${left}`);
        if (left === '42 min') break;
        await tapThrice(s.page);
        await s.page.waitForTimeout(400);
        assert.equal(await asked(), false, `asked with ${left} left`);
      }

      // Two taps aren't enough.
      const label = s.page.locator('.status.open').first();
      await label.tap();
      await label.tap();
      await s.page.waitForTimeout(700);
      assert.equal(await asked(), false);

      await tapThrice(s.page);
      await s.page.waitForFunction(() => document.getElementById('cs-question').open);
      assert.equal(await s.page.locator('#cs-question-title').innerText(), 'Studierst Du Informatik?');
      await s.page.click('#cs-no');
      await s.page.waitForFunction(() => !document.getElementById('cs-question').open);
      assert.equal(await modeOn(), false);

      await tapThrice(s.page);
      await s.page.waitForFunction(() => document.getElementById('cs-question').open);
      await s.page.click('#cs-yes');
      await s.page.waitForFunction(() => document.documentElement.dataset.mode === 'informatiker');
      assert.equal(await s.page.evaluate(() => JSON.parse(localStorage.getItem('mp')).mode), 'informatiker');

      // What it changes, at once and after a reload.
      for (const reload of [false, true]) {
        if (reload) await s.page.reload();
        await s.page.waitForFunction(() => document.documentElement.dataset.mode === 'informatiker' && !document.documentElement.classList.contains('loading'));
        assert.equal(await s.page.locator('.brand').innerText(), 'MENSAPLAN_ZUERICH');
        assert.match(await s.page.locator('.site-footer').innerText(), /^Update: \d{10}/);
        assert.doesNotMatch(await s.page.locator('body').innerText(), /[äöüÄÖÜ]/);
        const names = await s.page.$$eval('.dish:not([hidden]) .name-text', (els) => els.filter((el) => el.offsetParent).map((el) => el.innerText));
        assert.ok(names.length > 0 && names.every((name) => !/\s/.test(name) && name.includes('_')), JSON.stringify(names));
        assert.match(await s.page.locator('.status.open').first().innerText(), /^200 OK · TTL (\d+ min|\d+h \d\d)$/);
        assert.equal(await s.page.locator('#when-day').innerText(), zurichToday());
        assert.equal(await s.page.evaluate(() => document.querySelector('#back-today [data-mode-text="informatiker"]').textContent), 'cd ~');
        assert.match(await s.page.evaluate(() => document.querySelector('.cal-month [data-mode-text="informatiker"]').textContent),
          /^\d{4}-\d{2}( – \d{4}-\d{2})?$/);
        // Browsers write the names of fonts and generated texts with or without quotes.
        assert.match(await s.page.evaluate(() => getComputedStyle(document.body).fontFamily), /^["']?JetBrains Mono/);
        assert.equal(await s.page.evaluate(() => getComputedStyle(document.querySelector('.search-box'), '::before').content.replace(/["']/g, '')), '~/mensa>');
        await s.page.evaluate(() => { document.getElementById('no-results').hidden = false; });
        assert.equal(await s.page.locator('#no-results').innerText(), '404 Not Found');
        await s.page.evaluate(() => { document.getElementById('no-results').hidden = true; });

        await s.page.click('#open-settings');
        await s.page.waitForFunction(() => document.getElementById('settings').open);
        const settings = await s.page.evaluate(() => ({
          starred: document.querySelector('[data-open-page="star"] .nav-title').innerText,
          budget: document.getElementById('budget-title').innerText,
          sorting: document.querySelector('[data-open-page="goals"]').closest('.setting-group').querySelector('.group-title').innerText,
          near: document.getElementById('set-near').innerText,
          language: document.querySelector('#lang-setting h4').innerText,
          theme: document.querySelector('[data-setting="theme"]').closest('.setting-head').querySelector('h4').innerText,
          app: document.querySelector('#app-setting h4 [data-mode-text="informatiker"]').textContent,
          switches: [...document.querySelectorAll('#settings .switch')].map((el) => (getComputedStyle(el, '::before').content + getComputedStyle(el, '::after').content).replace(/["']/g, '')),
        }));
        assert.equal(settings.starred, 'Markierte Knoten');
        assert.equal(settings.near, 'Dijkstra verwenden');
        assert.deepEqual([settings.sorting, settings.language, settings.theme, settings.app], ['Comparator', 'Σ*', 'Theme', 'npm install mensaplan']);
        assert.match(settings.budget, /^max\s*g ∈ angezeigteGerichte\s*c\(g\)$/);
        assert.ok(settings.switches.length > 0 && settings.switches.every((c) => /^=(true|false)$/.test(c)), JSON.stringify(settings.switches));
        // A tap flips a switch, and it reads the other value then.
        const flipped = s.page.locator('[data-setting="protein"]');
        const before = await flipped.getAttribute('aria-checked');
        await flipped.click();
        assert.notEqual(await flipped.getAttribute('aria-checked'), before);
        await flipped.click();
        if (reload) break;
        await s.page.keyboard.press('Escape');
        await s.page.waitForFunction(() => !document.getElementById('settings').open);
      }

      // Its own switch, in the settings, turns it off.
      assert.equal(await s.page.locator('#set-mode').innerText(), 'informatiker');
      // Without loading the page again; every text is as on a page that never was in the mode.
      const texts = () => s.page.evaluate(() => {
        const out = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          // The example in the search bar is another one each time.
          if (walker.currentNode.data.trim() && !walker.currentNode.parentElement.closest('.search-try')) out.push(walker.currentNode.data);
        }
        return out;
      });
      await s.page.evaluate(() => { window.samePage = true; });
      await s.page.click('#mode-switch');
      await s.page.waitForFunction(() => !document.documentElement.dataset.mode);
      assert.equal(await s.page.evaluate(() => window.samePage && document.getElementById('settings').open), true, 'the page was loaded again');
      const after = await texts();
      const photos = await firstThumbs(s.page);
      await s.page.reload();
      await s.page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      await s.page.click('#open-settings');
      const fresh = await texts();
      assert.deepEqual(after.filter((text) => !fresh.includes(text)), []);
      assert.deepEqual(fresh.filter((text) => !after.includes(text)), []);
      assert.ok(photos.every((img) => !img.src.includes('ascii')), JSON.stringify(photos));
      assert.equal(await s.page.evaluate(() => document.documentElement.dataset.mode), undefined);
      assert.equal(await s.page.evaluate(() => JSON.parse(localStorage.getItem('mp')).mode), undefined);
      assert.equal(await s.page.locator('.brand').innerText(), 'Mensaplan Zürich');
      assert.equal(await s.page.locator('.status.open').first().innerText().then((text) => text.split(' · ')[0]), 'Offen');
      assert.equal(await s.page.locator('#set-mode').isVisible(), false);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('the Konami code lets it rain words in the Informatiker mode, and does nothing without it', async () => {
    const s = await openSite(t);
    const konami = async () => {
      for (const key of ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a']) {
        await s.page.keyboard.press(key);
      }
    };
    try {
      await konami();
      await s.page.waitForTimeout(300);
      assert.equal(await s.page.locator('#matrix-rain').count(), 0);
      assert.equal(await s.page.evaluate(() => document.documentElement.dataset.mode), undefined);

      await s.page.evaluate(() => localStorage.setItem('mp', JSON.stringify({ mode: 'informatiker', search: true })));
      await s.page.reload();
      // Typed into the search field, it is just text.
      await s.page.focus('#search');
      await konami();
      assert.equal(await s.page.locator('#matrix-rain').count(), 0);
      assert.equal(await s.page.inputValue('#search'), 'ba');
      await s.page.evaluate(() => document.activeElement.blur());

      await konami();
      await s.page.waitForSelector('#matrix-rain');
      await s.page.waitForSelector('#matrix-rain', { state: 'detached', timeout: 15000 });
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('in the Informatiker mode, the photos show as ASCII art, and without it as photos', async () => {
    const s = await openSite(t);
    try {
      await setMode(s.page, 'informatiker');
      await s.page.reload();
      assert.equal(await s.page.evaluate(() => document.documentElement.dataset.mode), 'informatiker');
      await waitFor(s.page, async () => {
        const imgs = [...document.querySelectorAll('.thumb')]
          .filter((img) => img.getBoundingClientRect().top < innerHeight && img.offsetParent);
        return imgs.length > 0 && imgs.every((img) => /-ascii2\.png$/.test(img.getAttribute('src')) && img.complete && img.naturalWidth > 0);
      }, null, { timeout: 20000 });

      // An opened dish shows its large photo drawn so.
      await s.page.evaluate(() => [...document.querySelectorAll('.dish-row.has-photo')].find((row) => row.offsetParent).click());
      const large = await waitFor(s.page, () => {
        const img = document.querySelector('.dish details[open] .photo');
        return img && !img.hidden && img.complete && img.naturalWidth > 0 && { src: img.getAttribute('src'), width: img.naturalWidth };
      }, null, { timeout: 20000 });
      assert.match(large.src, /-ascii2-large\.png$/);

      await setMode(s.page, '');
      await s.page.reload();
      assert.equal(await s.page.evaluate(() => document.documentElement.dataset.mode), undefined);
      // The canteens show once the page is set up; until then no photo is on screen.
      await s.page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      const thumbs = await firstThumbs(s.page);
      assert.ok(thumbs.length > 0 && thumbs.every((img) => /^\/photos\/[0-9a-f]+\.jpg$/.test(img.src)), JSON.stringify(thumbs));
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
