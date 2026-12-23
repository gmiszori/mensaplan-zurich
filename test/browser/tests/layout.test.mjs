// How a day is laid out once shown: the columns on wide screens (placeCards in app.js), the
// top bar, and the photos on the first screen.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESKTOP, inEachBrowser, launch, openSite, PHONE, switchTo, waitFor } from './helpers.mjs';

// The columns: how many, how many cards in each, and how tall each is.
const columns = (page) => page.$$eval('#canteens > .column', (cols) => cols.map((col) => ({
  cards: col.querySelectorAll('.canteen:not([hidden])').length,
  height: [...col.querySelectorAll('.canteen:not([hidden])')].reduce((sum, card) => sum + card.offsetHeight, 0),
  tallest: Math.max(0, ...[...col.querySelectorAll('.canteen:not([hidden])')].map((card) => card.offsetHeight)),
})));

inEachBrowser((t) => {
  test('on a wide screen, the cards are shared out over the columns, also after a switch', async () => {
    const s = await openSite(t, DESKTOP);
    try {
      for (const day of [null, s.days[1], s.days[2]]) {
        if (day) await switchTo(s.page, day);
        const cols = await columns(s.page);
        const shown = await s.page.$$eval('.canteen:not([hidden])', (cards) => cards.length);
        assert.equal(cols.length, 3, `${cols.length} columns at ${DESKTOP.viewport.width}px`);
        assert.equal(cols.reduce((sum, col) => sum + col.cards, 0), shown, 'a card is missing from the columns');
        assert.ok(cols.every((col) => col.cards > 0), `an empty column: ${JSON.stringify(cols)}`);
        // Each card goes to the shortest column, so no column is longer than another by more
        // than its tallest card.
        const heights = cols.map((col) => col.height);
        assert.ok(Math.max(...heights) - Math.min(...heights) <= Math.max(...cols.map((col) => col.tallest)), `unbalanced: ${JSON.stringify(cols)}`);
      }
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('the cards are shared out again when the window gets wider', async () => {
    const s = await openSite(t, DESKTOP);
    try {
      await s.page.setViewportSize({ width: 2000, height: 900 });
      await s.page.waitForFunction(() => document.querySelectorAll('#canteens > .column').length === 4);
      await s.page.setViewportSize({ width: 600, height: 900 });
      await s.page.waitForFunction(() => document.querySelectorAll('#canteens > .column').length === 0
        && document.querySelectorAll('#canteens > .canteen').length > 0);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('what sticks under the top bar knows its height, also after a switch', async () => {
    const s = await openSite(t);
    try {
      const offset = () => s.page.evaluate(() => ({
        offset: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bar-offset')),
        bar: document.getElementById('topbar').offsetHeight,
      }));
      let { offset: before, bar } = await offset();
      assert.equal(before, bar);
      await switchTo(s.page, s.days[1]);
      ({ offset: before, bar } = await offset());
      assert.equal(before, bar);
      // A taller bar (the search bar turned on) is noticed.
      await s.page.evaluate(() => { document.getElementById('topbar').style.paddingBottom = '40px'; });
      await s.page.waitForFunction(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bar-offset'))
        === document.getElementById('topbar').offsetHeight);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('at the end of the page, the floating buttons cover nothing of the footer', async () => {
    for (const device of [PHONE, DESKTOP]) {
      const s = await openSite(t, device);
      try {
        await switchTo(s.page, s.days[1]); // another day than today: "Back to today" floats too
        const { footer, buttons } = await s.page.evaluate(() => {
          window.scrollTo(0, document.documentElement.scrollHeight);
          const box = (el) => el.getBoundingClientRect();
          return {
            footer: Math.max(...[...document.querySelector('.footer-inner').children].map((el) => box(el).bottom)),
            buttons: Math.min(box(document.getElementById('when')).top, box(document.getElementById('back-today')).top),
          };
        });
        assert.ok(footer <= buttons, `the footer ends at ${footer}px, the buttons start at ${buttons}px`);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('after a switch, the photos on the first screen are there when the menus show', async () => {
    const s = await openSite(t);
    try {
      await switchTo(s.page, s.days[1]);
      const missing = await s.page.$$eval('.thumb', (imgs) => imgs.filter((img) => img.offsetParent
        && img.getBoundingClientRect().top < innerHeight && !(img.complete && img.naturalWidth > 0)).length);
      assert.equal(missing, 0, `${missing} photos on the first screen not loaded`);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('an opened dish shows its large photo, 828 pixels wide', async () => {
    const s = await openSite(t);
    try {
      // The first dish with a photo of the meal shown (lunch or dinner, by the time of day).
      await s.page.evaluate(() => [...document.querySelectorAll('.dish-row.has-photo')].find((row) => row.offsetParent).click());
      const photo = await s.page.waitForFunction(() => {
        const img = document.querySelector('details[open] .photo');
        return img && img.complete && img.naturalWidth > 0 && { src: new URL(img.src).pathname, width: img.naturalWidth };
      }, null, { timeout: 10000 });
      const { src, width } = await photo.jsonValue();
      assert.match(src, /^\/photos\/[0-9a-f]+-large3\.jpg$/);
      assert.equal(width, 828);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  // The dish opened by openWithNutrition.
  const opened = '.dish[data-nutrition] details[open]';
  const openWithNutrition = async (page, selector) => {
    await page.evaluate((selector) => [...document.querySelectorAll(`${selector} .dish-row`)].find((row) => row.offsetParent).click(), selector);
    await page.waitForFunction(([opened, selector]) => {
      const details = document.querySelector(opened);
      return details?.closest('.dish').matches(selector) && !details.getAttribute('style') && document.querySelectorAll('.dish details[open]').length === 1;
    }, [opened, selector]);
  };
  const tapNutrition = async (page, open) => {
    await page.evaluate((opened) => document.querySelector(`${opened} [data-nutrition-toggle]`).click(), opened);
    await page.waitForFunction(([opened, open]) => {
      const wrap = document.querySelector(`${opened} .nutrition-wrap`);
      return wrap.getAnimations().length === 0 && wrap.hidden === !open;
    }, [opened, open]);
  };

  test('an opened dish shows its nutrition per portion where the weight is known, else per 100 g', async () => {
    const s = await openSite(t);
    const texts = (selector) => s.page.$$eval(`${opened} ${selector}`, (els) => els.filter((el) => el.checkVisibility()).map((el) => el.innerText.trim().replace(/\s+/g, ' ')));
    try {
      await openWithNutrition(s.page, '.dish[data-portion]');
      assert.match((await texts('.macros-title'))[0], /^(Nutrition · per portion|Nährwerte · pro Portion) \(350 g\)$/);
      // From the exact values: 130.4 kcal per 100 g are 456 in 350 g, not 455.
      assert.deepEqual(await texts('.macros b'), ['456', '52.5 g', '15.8 g', '21 g']);
      await tapNutrition(s.page, true);
      const rows = await texts('.nutrition > div');
      assert.match(rows[0], /^(per portion 350 g per 100 g|pro Portion 350 g pro 100 g)$/);
      assert.match(rows[1], / 456 kcal 1908 kJ 130 kcal 544 kJ$/);
      assert.match(rows[2], / 15\.8 g 4\.5 g$/);
      assert.equal(rows.length, 8, 'fibre, which is not published, has no row');
      // Nothing is cut off or runs into the next column on a phone.
      assert.equal(await s.page.$$eval(`${opened} .nutrition :is(dt, dd)`, (cells) => cells.filter((cell) => cell.scrollWidth > cell.clientWidth + 1).length), 0);

      await openWithNutrition(s.page, '.dish[data-nutrition]:not([data-portion])');
      assert.match((await texts('.macros-title'))[0], /^(Nutrition · per 100 g|Nährwerte · pro 100 g)$/);
      assert.deepEqual(await texts('.macros b'), ['130', '15 g', '4.5 g', '6 g']);
      await tapNutrition(s.page, true);
      const single = await texts('.nutrition > div');
      assert.match(single[0], / 130 kcal · 544 kJ$/);
      assert.equal(single.length, 7);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('"Hide nutrition" leaves an opened dish its values behind a button; off, they show as before', async () => {
    const s = await openSite(t);
    // What the opened dish shows of its values.
    const shown = () => s.page.evaluate((opened) => {
      const details = document.querySelector(opened);
      const visible = (selector) => [...details.querySelectorAll(selector)].some((el) => el.checkVisibility());
      return {
        summary: visible('.macros') || visible('.macros-title'),
        list: visible('.nutrition'),
        basis: visible('.nutrition .basis'),
        button: details.querySelector('[data-nutrition-toggle]').innerText.trim(),
      };
    }, opened);
    const dish = '.dish[data-nutrition]:not([data-portion])';
    try {
      // Off by default: the summary shows, and the button opens the list of all values.
      assert.equal(await s.page.getAttribute('[data-setting="hideNutrition"]', 'aria-checked'), 'false');
      await openWithNutrition(s.page, dish);
      const before = await shown();
      assert.deepEqual({ ...before, button: '' }, { summary: true, list: false, basis: false, button: '' });
      assert.match(before.button, /^(All values|Alle Werte)$/);
      await tapNutrition(s.page, true);
      assert.deepEqual({ ...await shown(), button: '' }, { summary: true, list: true, basis: false, button: '' });
      await tapNutrition(s.page, false);

      // Turned on, it applies to the open dish at once, and after a reload.
      await s.page.evaluate(() => document.querySelector('[data-setting="hideNutrition"]').click());
      for (const reload of [false, true]) {
        if (reload) {
          await s.page.reload();
          await openWithNutrition(s.page, dish);
        }
        const hidden = await shown();
        assert.deepEqual({ ...hidden, button: '' }, { summary: false, list: false, basis: false, button: '' });
        assert.match(hidden.button, /^(Nutrition|Nährwerte)$/);
        await tapNutrition(s.page, true);
        const all = await shown();
        assert.deepEqual({ ...all, button: '' }, { summary: false, list: true, basis: true, button: '' });
        assert.match(all.button, /^(Hide values|Werte ausblenden)$/);
        await tapNutrition(s.page, false);
        assert.equal((await shown()).list, false);
      }
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  // Opening a dish while one below it is open: the one below starts closing where it is, its
  // large photo, name and details where they were, and only then moves down as the upper one
  // grows.
  test('opening a dish above the open one, the open one starts closing where it is', async () => {
    const s = await openSite(t);
    try {
      await s.page.evaluate(() => {
        const rows = [...document.querySelectorAll('.dish-row.has-photo')].filter((r) => r.offsetParent);
        [window.upper, window.lower] = rows;
        window.lower.click();
      });
      await s.page.waitForFunction(() => window.lower.parentElement.matches('[open].expanded') && !window.lower.parentElement.getAttribute('style'));
      const moved = await s.page.evaluate(() => new Promise((resolve) => {
        // Where the lower dish's large photo and details are on the page, before the tap and in
        // the first frame of its closing.
        const lower = window.lower.parentElement;
        const at = (el) => el.getBoundingClientRect().top + scrollY;
        const photo = at(lower.querySelector('.photo'));
        const detail = at(lower.querySelector('.dish-detail'));
        const name = at(lower.querySelector('.dish-name'));
        const sample = () => {
          if (!lower.classList.contains('closing')) {
            requestAnimationFrame(sample);
            return;
          }
          const copy = lower.querySelector('img:not([class])'); // the large photo, shrinking
          resolve({
            photo: Math.abs(at(copy) - photo),
            detail: Math.abs(at(lower.querySelector('.dish-detail')) - detail),
            name: Math.abs(at(lower.querySelector('.dish-name')) - name),
          });
        };
        window.upper.click();
        requestAnimationFrame(sample);
      }));
      assert.ok(moved.photo < 2 && moved.detail < 2 && moved.name < 2, `moved at the start: ${JSON.stringify(moved)}`);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('an opened dish loses the divider above it only when it shows its large photo', async () => {
    const s = await openSite(t);
    try {
      // Two dishes shown with a photo (not the first, which never has a divider); the second
      // without it, as when its photo failed (see dropPhoto in app.js). Not every meal has a
      // dish without a photo on the test site.
      await s.page.evaluate(() => {
        const rows = [...document.querySelectorAll('.dish-row.has-photo')]
          .filter((r) => r.offsetParent && !r.closest('.dish').matches(':first-child, .first-shown'));
        [window.withPhoto, window.withoutPhoto] = rows;
        window.withoutPhoto.classList.remove('has-photo');
        for (const img of window.withoutPhoto.querySelectorAll('.thumb, .photo')) img.remove();
      });
      // The divider above an opened dish, once it opened (with its large photo, if it has one)
      // and the divider faded.
      const divider = async (withPhoto) => {
        await s.page.evaluate((withPhoto) => (withPhoto ? window.withPhoto : window.withoutPhoto).click(), withPhoto);
        await s.page.waitForFunction((withPhoto) => {
          const details = (withPhoto ? window.withPhoto : window.withoutPhoto).parentElement;
          return details.open && details.classList.contains('expanded') === withPhoto && !details.getAttribute('style');
        }, withPhoto, { timeout: 5000 });
        await new Promise((resolve) => setTimeout(resolve, 500)); // the divider fades
        const color = await s.page.evaluate((withPhoto) => getComputedStyle((withPhoto ? window.withPhoto : window.withoutPhoto).closest('.dish')).borderTopColor, withPhoto);
        await s.page.evaluate((withPhoto) => (withPhoto ? window.withPhoto : window.withoutPhoto).click(), withPhoto); // closed again
        await s.page.waitForFunction(() => !document.querySelector('.dish details[open]'), null, { timeout: 5000 });
        return color;
      };
      assert.notEqual(await divider(false), 'rgba(0, 0, 0, 0)', 'a dish without a photo lost its divider');
      assert.equal(await divider(true), 'rgba(0, 0, 0, 0)', 'a dish with its large photo kept its divider');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  // The row of a closing dish: shown all along, as the dish shrinks back into it. Its details
  // stay where they were as the dish shrinks over them.
  test('a closing dish shows its row all along, its details stay, and it leaves nothing behind', async () => {
    const s = await openSite(t);
    try {
      await s.page.evaluate(() => { window.row = [...document.querySelectorAll('.dish-row.has-photo')].find((row) => row.offsetParent); window.row.click(); });
      await s.page.waitForFunction(() => window.row.parentElement.matches('[open].expanded') && !window.row.parentElement.style.height);
      const { faintest, moved } = await s.page.evaluate(() => new Promise((resolve) => {
        // Every frame until closed: the lowest opacity of the row's name, the row and the dish,
        // and how far the details moved, while still shown.
        const parts = [window.row.querySelector('.dish-name'), window.row, window.row.parentElement];
        const detail = window.row.parentElement.querySelector('.dish-detail');
        const from = detail.getBoundingClientRect().top;
        let lowest = 1;
        let most = 0;
        const start = performance.now();
        const sample = () => {
          for (const part of parts) lowest = Math.min(lowest, Number(getComputedStyle(part).opacity));
          if (window.row.parentElement.open) most = Math.max(most, Math.abs(detail.getBoundingClientRect().top - from));
          if (performance.now() - start < 800) requestAnimationFrame(sample);
          else resolve({ faintest: lowest, moved: most });
        };
        window.row.click();
        requestAnimationFrame(sample);
      }));
      assert.equal(faintest, 1, 'the row faded');
      assert.ok(moved < 1, `the details moved ${moved}px`);
      const left = await s.page.evaluate(() => {
        const details = window.row.parentElement;
        return { open: details.open, classes: details.className, style: details.getAttribute('style') || '', copies: details.querySelectorAll('img:not([class])').length };
      });
      assert.deepEqual(left, { open: false, classes: '', style: '', copies: 0 });
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a dish whose large photo is slow opens within a second, and the photo grows in when it comes', async () => {
    const s = await openSite(t);
    try {
      // The large photo isn't saved yet, and comes after 2.5 s.
      await s.page.evaluate(async () => {
        window.row = [...document.querySelectorAll('.dish-row.has-photo')].find((row) => row.offsetParent);
        await (await caches.open('mp-photos')).delete(new URL(window.row.querySelector('.photo').dataset.src, location.href).href);
      });
      await t.site.mode('photodelay=2500');
      await s.page.evaluate(() => window.row.click());
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(await s.page.evaluate(() => window.row.classList.contains('loading-photo')), true, 'the thumbnail doesn\'t pulse');
      await s.page.waitForFunction(() => window.row.parentElement.open, null, { timeout: 2000 });
      assert.equal(await s.page.evaluate(() => window.row.parentElement.classList.contains('expanded')), false);
      assert.equal(await s.page.evaluate(() => window.row.classList.contains('loading-photo')), false);
      await s.page.waitForFunction(() => window.row.parentElement.classList.contains('expanded'), null, { timeout: 5000 });
      await s.page.waitForFunction(() => !window.row.parentElement.getAttribute('style'), null, { timeout: 2000 });
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });
  test('on a slow connection, the menus show after a second, their photos shimmering until they come', async () => {
    const s = await launch(t); // nothing saved yet, as on a first visit
    try {
      await t.site.mode('thumbdelay=2500');
      const started = Date.now();
      await s.page.goto(`${t.site.url}/`, { waitUntil: 'commit' });
      await s.page.waitForFunction(() => document.getElementById('canteens')
        && !document.documentElement.classList.contains('loading'), null, { timeout: 2500, polling: 50 });
      const shownAfter = Date.now() - started;
      assert.ok(shownAfter < 2400, `the menus waited for the photos: ${shownAfter} ms`);
      const pending = await s.page.$$eval('.thumb.pending', (imgs) => imgs.filter((img) => img.offsetParent
        && img.getBoundingClientRect().top < innerHeight).length);
      assert.ok(pending > 0, 'no photo on the first screen shimmers');
      // Once they came, they show, and nothing shimmers on the first screen any more.
      await s.page.waitForFunction(() => [...document.querySelectorAll('.thumb')]
        .filter((img) => img.offsetParent && img.getBoundingClientRect().top < innerHeight)
        .every((img) => !img.classList.contains('pending') && img.complete && img.naturalWidth > 0), null, { timeout: 8000 });
      assert.deepEqual(s.errors, []);
    } finally {
      await t.site.mode();
      await s.close();
    }
  });

  test('the canteens that serve nothing at the meal shown are listed after the others', async () => {
    const s = await openSite(t);
    try {
      const listed = () => s.page.$$eval('#not-serving li:not([hidden])', (items) => items.map((li) => li.dataset.id));
      const serving = await s.page.$$eval('.canteen:not([hidden])', (cards) => cards.map((card) => card.dataset.id));
      const idle = await listed();
      assert.ok(idle.length > 0 && await s.page.isVisible('#not-serving'), 'no list of canteens without menus');
      assert.deepEqual(idle.filter((id) => serving.includes(id)), [], 'a canteen both served and listed');
      // Only the canteen that served on this weekday last week: another did on another weekday
      // only, and the rest never does.
      assert.equal(idle.length, 1, `listed ${idle}`);
      // After the last canteen.
      const [lastCard, list] = await s.page.$$eval('.canteen:not([hidden]), #not-serving', (els) => els.map((el) => el.getBoundingClientRect().bottom));
      assert.ok(list >= lastCard, 'the list is above a canteen');
      // A favourite comes first.
      const fav = idle[idle.length - 1];
      await s.page.evaluate((id) => localStorage.setItem('mp', JSON.stringify({ v: 2, fav: [id], search: true })), fav);
      await s.page.reload();
      await s.page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      assert.equal((await listed())[0], fav);
      assert.equal(await s.page.isVisible('#not-serving li.fav .fav-mark'), true, 'no star at the favourite');
      // Not while searching.
      await s.page.fill('#search', 'zzz');
      assert.equal(await s.page.isVisible('#not-serving'), false);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('an opened dish shares a link that shows the dish in a message and opens it', async () => {
    const s = await openSite(t);
    try {
      // The share sheet, as on a phone: what it was given.
      await s.page.evaluate(() => {
        navigator.share = async (data) => { window.shared = data; };
      });
      // A dish of the second canteen shown, so that the link has to scroll to it.
      const { id, name } = await s.page.evaluate(() => {
        const card = [...document.querySelectorAll('.canteen')].filter((c) => !c.hidden)[1];
        const dish = [...card.querySelectorAll('.dish')].find((d) => d.offsetParent);
        dish.querySelector('.dish-row').click();
        return { id: card.dataset.id, name: dish.dataset.name };
      });
      await s.page.waitForSelector('details[open] [data-share]');
      await s.page.click('details[open] [data-share]');
      const shared = await waitFor(s.page, () => window.shared);
      const url = new URL(shared.url);
      assert.equal(url.hash, `#${id}`);
      assert.equal(url.searchParams.get('day'), await s.page.evaluate(() => document.body.dataset.date));
      assert.match(url.searchParams.get('meal'), /^(lunch|dinner)$/);
      assert.match(url.searchParams.get('dish'), /^[0-9a-f]{8}$/);
      assert.equal(url.searchParams.get('lang'), null, 'a language in an English link');
      assert.ok(shared.text.includes(await s.page.$eval(`.canteen[data-id="${id}"]`, (card) => card.dataset.name)), shared.text);
      // In a message, the link shows the dish: the server finds it by the id the page made.
      const html = await (await s.page.request.get(shared.url)).text();
      const title = html.match(/<meta property="og:title" content="([^"]*)">/)?.[1]
        .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'); // &amp; last: "&amp;lt;" is "&lt;"
      assert.equal(title, name);
      // Opening the link: the dish is open and on the screen, and the address
      // no longer names either.
      await s.page.goto(shared.url);
      await s.page.waitForFunction(() => !document.documentElement.classList.contains('loading') && !location.hash);
      const opened = await waitFor(s.page, (n) => {
        const d = [...document.querySelectorAll('.dish')].find((dish) => dish.dataset.name === n && dish.querySelector('details[open]'));
        return d && { top: d.getBoundingClientRect().top };
      }, name);
      const height = await s.page.evaluate(() => window.innerHeight);
      assert.ok(opened.top >= 0 && opened.top < height, `the dish is at ${Math.round(opened.top)}px`);
      assert.equal(await s.page.evaluate(() => location.search.includes('dish=')), false);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('the star under an open dish never wraps: where its words don\'t fit, it shows only ☆', async () => {
    for (const [options, compact] of [
      [{ ...PHONE, viewport: { width: 320, height: 700 }, locale: 'de-CH' }, true],
      [DESKTOP, false],
    ]) {
      const s = await openSite(t, options, '10:00');
      try {
        // A dish without nutrition values: the longest text on the left.
        const n = await s.page.$$eval('.dishes:not([hidden]) > .dish:not([hidden])', (dishes) => dishes
          .findIndex((d) => d.querySelector('template.detail')?.content.querySelector('.no-nutrition')));
        assert.ok(n >= 0, 'a dish without nutrition values');
        const dish = s.page.locator('.dishes:not([hidden]) > .dish:not([hidden])').nth(n);
        await dish.locator('summary').click();
        await s.page.waitForFunction(() => document.querySelector('details[open] .actions'));
        await s.page.waitForTimeout(500);
        const row = await dish.locator('.actions').evaluate((actions) => ({
          compact: actions.classList.contains('compact'),
          overflows: actions.scrollWidth > actions.clientWidth + 1,
          lines: [...actions.querySelectorAll('[data-star], [data-share]')].map((button) => {
            const lineHeight = parseFloat(getComputedStyle(button).lineHeight) || 20;
            return Math.round(button.querySelector(':scope > :not([hidden])')?.getBoundingClientRect().height / lineHeight) || 1;
          }),
        }));
        assert.equal(row.compact, compact, JSON.stringify(row));
        assert.equal(row.overflows, false, 'nothing sticks out');
        assert.equal(await s.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'the page no wider than the screen');
        assert.ok(row.lines.every((n) => n === 1), `the buttons on one line: ${row.lines}`);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });
});
