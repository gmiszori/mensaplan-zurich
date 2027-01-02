// How a day is laid out once shown: the columns on wide screens (placeCards in app.js), the
// top bar, and the photos on the first screen.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESKTOP, inEachBrowser, launch, openSite, PHONE, switchTo, waitFor, zurichAt } from './helpers.mjs';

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
        offset: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bar-height')),
        bar: document.getElementById('topbar').getBoundingClientRect().height,
      }));
      let { offset: before, bar } = await offset();
      assert.ok(Math.abs(before - bar) < 0.1, `${before}px, the bar ${bar}px`);
      await switchTo(s.page, s.days[1]);
      ({ offset: before, bar } = await offset());
      assert.ok(Math.abs(before - bar) < 0.1, `${before}px, the bar ${bar}px`);
      // A taller bar (the search bar turned on) is noticed.
      await s.page.evaluate(() => { document.getElementById('topbar').style.paddingBottom = '40px'; });
      await s.page.waitForFunction(() => Math.abs(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bar-height'))
        - document.getElementById('topbar').getBoundingClientRect().height) < 0.1);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  // The bar goes out and in with the page: compared at every step with how far out it has to be,
  // worked out from the steps alone. With every dish open, the canteens' titles go with it.
  test('the top bar goes out of the window and back in with the scrolling', async () => {
    for (const [device, all] of [[PHONE, false], [DESKTOP, false], [PHONE, true], [DESKTOP, true]]) {
      const s = await openSite(t, { ...device, viewport: { width: device.viewport.width, height: 500 } }, '10:00');
      try {
        const { page } = s;
        await page.evaluate((all) => localStorage.setItem('mp', JSON.stringify({ v: 2, search: true, openAll: all })), all);
        await page.reload();
        await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
        await page.waitForTimeout(400);
        // Every photo is there, as those that load on the way make the page longer.
        await waitFor(page, () => [...document.querySelectorAll('.dish img')].filter((img) => img.offsetParent && img.getAttribute('src'))
          .every((img) => { img.loading = 'eager'; return img.complete; }));
        await page.waitForTimeout(400);
        const { off, steps, first, stuck } = await page.evaluate(async (all) => {
          const bar = document.getElementById('topbar');
          const out = () => 0 - bar.getBoundingClientRect().top;
          const frames = async (n) => { for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame); };
          const height = bar.getBoundingClientRect().height;
          const max = document.documentElement.scrollHeight - innerHeight;
          let want = 0;
          let y = 0;
          const off = [];
          // Each title is at its canteen's top, or right under the bar, but never below its canteen.
          let stuck = 0;
          const titles = (when) => {
            if (!all) return;
            for (const card of document.querySelectorAll('.canteen:not([hidden])')) {
              const box = card.getBoundingClientRect();
              const head = card.querySelector('.canteen-head').getBoundingClientRect();
              const [top, under] = [box.top + 7, height - want - 1];
              const right = Math.min(Math.max(top, under), box.bottom - 16 - head.height);
              if (right > top) stuck++;
              if (Math.abs(head.top - right) > 1.5) off.push(`${when}: the title of ${card.dataset.name} at ${head.top} instead of ${right}`);
            }
          };
          // Down slowly and fast, back a little, to and fro, with and without a rest, to both ends.
          const by = [10, 20, 30, 7, -5, -20, 40, 200, -15, -15, 8, -100, 60, 'rest', -30, 'rest', 25, -400, 300, 'rest', -20, 20, 5000, -10, 'rest', -30, -30, 90, -5000, 15, 'rest', 50, -9, -9, -9, 3];
          for (const step of by) {
            if (step === 'rest') {
              await new Promise((resolve) => setTimeout(resolve, 250));
            } else {
              const to = Math.min(Math.max(y + step, 0), max);
              want = Math.min(Math.max(want + to - y, 0), height, to);
              // Two steps the page hears of as one would be another way.
              const heard = to === y ? null : new Promise((resolve) => addEventListener('scroll', resolve, { once: true }));
              y = to;
              scrollTo(0, y);
              await heard;
              await frames(3);
            }
            if (Math.abs(out() - want) > 1) off.push(`after ${step} at ${y}: ${out()} instead of ${want}`);
            titles(`after ${step} at ${y}`);
          }
          // Rested, it moves with the page at once, before any script hears of the scrolling.
          await new Promise((resolve) => setTimeout(resolve, 250));
          scrollTo(0, 0);
          await new Promise((resolve) => setTimeout(resolve, 250));
          scrollTo(0, 30);
          return { off, steps: by.length, first: out(), stuck };
        }, all);
        assert.deepEqual(off, [], `${off.length} of ${steps} steps`);
        assert.equal(first, 30);
        if (all) assert.ok(stuck > 20, `only ${stuck} titles under the bar`);
        // The window gets taller and shorter as Safari's own bars go and come: the bar stays put.
        await page.evaluate(() => scrollTo(0, 400));
        await page.waitForTimeout(250);
        await page.evaluate(() => scrollBy(0, -20));
        const at = () => page.evaluate(() => Math.round(document.getElementById('topbar').getBoundingClientRect().top));
        const before = await at();
        for (const height of [560, 500]) {
          await page.setViewportSize({ width: device.viewport.width, height });
          assert.equal(await at(), before, `in a window ${height}px high`);
        }
        // Fewer dishes: the bar's place makes the page no longer than what is on it.
        await page.evaluate(() => scrollTo(0, 1e6));
        await page.waitForTimeout(300);
        await page.fill('#search', 'zzzz');
        await page.waitForTimeout(400);
        const { page: length, content, top } = await page.evaluate(() => ({
          page: document.documentElement.scrollHeight, content: Math.max(innerHeight, document.querySelector('.site-footer').getBoundingClientRect().bottom + scrollY),
          top: document.getElementById('topbar').getBoundingClientRect().top,
        }));
        assert.ok(Math.abs(length - content) <= 1, `the page is ${length}px long, its content ${content}px`);
        assert.equal(top, 0, 'the bar is not in while searching');
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  // Safari on iPhones paints the areas behind the clock and behind its address bar in one colour,
  // hiding the page there, once anything visible that is sticky or fixed and nearly as wide as the
  // window touches them, and keeps doing so (see .bar-track in app.css). No browser here shows
  // it: that there is no such thing is checked instead, from the first moment on.
  test('nothing makes Safari on iPhones hide the page behind the clock and the address bar', async () => {
    for (const all of [false, true]) {
      const s = await launch(t, PHONE);
      try {
        const { page } = s;
        await s.context.addInitScript((all) => {
          localStorage.setItem('mp-tips', JSON.stringify({ days: 0, last: '', done: ['welcome', 'fav', 'install'], shown: '', which: '' }));
          localStorage.setItem('mp', JSON.stringify({ v: 2, search: true, openAll: all }));
          window.found = new Set();
          // Safari takes a box for visible, too, when something visible in it has no layer of its own.
          const shows = (el) => getComputedStyle(el).visibility === 'visible'
            || [...el.children].some((child) => getComputedStyle(child).position === 'static' && getComputedStyle(child).display !== 'none' && shows(child));
          window.look = () => {
            for (const el of document.body?.querySelectorAll('*') ?? []) {
              const style = getComputedStyle(el);
              if (!/fixed|sticky/.test(style.position) || style.display === 'none' || !shows(el)) continue;
              if (el.getBoundingClientRect().width >= 0.9 * innerWidth) window.found.add(el.className);
            }
          };
          const each = () => { window.look(); requestAnimationFrame(each); };
          requestAnimationFrame(each);
        }, all);
        await page.goto(`${t.site.url}/`);
        await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
        for (const y of [0, 300, 250, 1e6]) {
          await page.evaluate((y) => scrollTo(0, y), y);
          await page.waitForTimeout(200);
        }
        assert.deepEqual(await page.evaluate(() => [...window.found]), [], `every dish open: ${all}`);
        assert.ok(await page.evaluate(() => document.getElementById('topbar').checkVisibility({ visibilityProperty: true })), 'the bar is invisible');
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  // There, the bar goes out past the clock as well, which stands above the window's top: in Safari
  // and in the app on the home screen, which doesn't call itself Safari. Not before iOS 26, nor
  // held sideways, nor in other browsers, which have a bar of their own there.
  test('on iPhones, the top bar goes out past the clock and comes back in', async () => {
    const agent = (rest) => `Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ${rest}`;
    const [safari, app, chrome] = [agent('Version/27.3 Mobile/15E148 Safari/604.1'), agent('Mobile/15E148'), agent('CriOS/143.0.0.0 Mobile/15E148 Safari/604.1')];
    for (const [what, userAgent, standalone, clock, old, width] of [
      ['Safari', safari, false, 68], ['the app', app, true, 68], ['Safari before iOS 26', safari, false, 0, true],
      ['the app before iOS 26', app, true, 0, true], ['the app held sideways', app, true, 0, false, 700], ['Chrome', chrome, false, 0]]) {
      const s = await launch(t, { ...PHONE, viewport: { width: width ?? 390, height: 500 }, userAgent });
      try {
        const { page } = s;
        await s.context.addInitScript(({ standalone, old }) => {
          Object.defineProperty(Navigator.prototype, 'standalone', { get: () => standalone, configurable: true });
          const supports = CSS.supports.bind(CSS);
          CSS.supports = (...what) => (what[0] === 'animation-timeline' ? !old : supports(...what));
          localStorage.setItem('mp-tips', JSON.stringify({ days: 0, last: '', done: ['welcome', 'fav', 'install'], shown: '', which: '' }));
        }, { standalone, old });
        await page.goto(`${t.site.url}/`);
        await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
        const { out, height } = await page.evaluate(async () => {
          const bar = document.getElementById('topbar');
          const out = [];
          for (const y of [20, 400, 500, 480, 300, 0, 300]) {
            scrollTo(0, y);
            await new Promise((resolve) => setTimeout(resolve, 200));
            out.push(Math.round(0 - bar.getBoundingClientRect().top));
          }
          return { out, height: bar.offsetHeight };
        });
        const furthest = height + clock;
        assert.deepEqual(out, [20, furthest, furthest, furthest - 20, 0, 0, furthest], what);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  // With every dish open, the bar's glass stays behind the clock when the bar goes on out past it, so
  // it always ends where the title at the window's top begins. The browser alone keeps it there: no
  // script may have to follow the scrolling, as the dishes would show in between until it does.
  test("on iPhones, the bar's glass stays behind the clock above a canteen's title", async () => {
    const userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
    for (const iPhone of [true, false]) {
      const s = await launch(t, { ...PHONE, viewport: { width: 390, height: 500 }, ...(iPhone && { userAgent }) });
      try {
        const { page } = s;
        await s.context.addInitScript((iPhone) => {
          if (iPhone) Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true });
          const supports = CSS.supports.bind(CSS);
          CSS.supports = (...what) => what[0] === 'animation-timeline' || supports(...what);
          localStorage.setItem('mp-tips', JSON.stringify({ days: 0, last: '', done: ['welcome', 'fav', 'install'], shown: '', which: '' }));
          localStorage.setItem('mp', JSON.stringify({ v: 2, openAll: true }));
        }, iPhone);
        await page.goto(`${t.site.url}/`);
        await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
        const { seen, bars, height, shown } = await page.evaluate(async () => {
          const bar = document.getElementById('topbar');
          const glass = document.querySelector('.bar-glass');
          const head = document.querySelector('.canteen:not([hidden]) .canteen-head');
          const height = bar.getBoundingClientRect().height;
          const seen = [];
          const bars = [];
          const look = () => {
            const { top, bottom } = bar.getBoundingClientRect();
            const end = glass.getBoundingClientRect().top + height; // the box itself has no height
            bars.push(Math.round(0 - top));
            seen.push([Math.round(end), Math.round(Math.max(bottom, 0)), Math.round(head.getBoundingClientRect().top - end)]);
          };
          scrollTo(0, 150);
          await new Promise((resolve) => setTimeout(resolve, 250));
          scrollTo(0, 100);
          await new Promise((resolve) => setTimeout(resolve, 250));
          look();
          // Looked at right away, before any script hears of the scrolling: slow, fast, and back.
          for (const by of [10, 20, 40, 150, -30, -30, -40]) {
            if (by === -30) await new Promise((resolve) => setTimeout(resolve, 250));
            scrollBy(0, by);
            look();
          }
          const before = getComputedStyle(glass, '::before');
          return { seen, bars, height, shown: [before.visibility, before.top, parseFloat(before.height) - height, getComputedStyle(bar, '::before').display] };
        });
        for (const [end, wanted, title] of seen) {
          assert.ok(Math.abs(end - wanted) <= 1 && title <= 0 && title >= -2, `iPhone: ${iPhone}, the glass's end, the bar's or the window's top, and the title below it: ${JSON.stringify(seen)}`);
        }
        assert.equal(Math.max(...bars), Math.round(height) + (iPhone ? 68 : 0));
        assert.deepEqual(shown, ['visible', '-80px', 80, 'none']);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  // Behind its address bar, Safari on iPhones paints the colour of what is at the window's bottom
  // edge, but only looks when something fixed comes or goes: .sheet-edge does once a sheet is open.
  test('an open sheet tells Safari on iPhones its colour', async () => {
    for (const [device, theme] of [[PHONE, 'dark'], [PHONE, 'light'], [DESKTOP, 'dark']]) {
      const s = await openSite(t, { ...device, colorScheme: theme }, '10:00');
      try {
        const { page } = s;
        for (const [id, open] of [['settings', '#open-settings'], ['settings', '#open-settings'], ['week', '.canteen:not([hidden]) .canteen-name']]) {
          await page.evaluate((id) => {
            window.added = 0;
            const sheet = document.getElementById(id);
            window.watching?.disconnect();
            window.watching = new MutationObserver((all) => {
              for (const change of all) for (const el of change.addedNodes) if (el.className === 'sheet-edge') window.added = sheet.getAnimations().length === 0 ? 1 : -1;
            });
            window.watching.observe(sheet, { childList: true });
          }, id);
          await page.locator(open).first().click();
          await page.waitForFunction(() => window.added !== 0);
          const seen = await page.evaluate((id) => {
            const sheet = document.getElementById(id);
            const edges = sheet.querySelectorAll('.sheet-edge');
            const box = edges[0].getBoundingClientRect();
            const style = getComputedStyle(edges[0]);
            return { added: window.added, edges: edges.length, shown: style.display !== 'none', box: [box.width / innerWidth, innerHeight - box.bottom, box.height],
              same: style.backgroundColor === getComputedStyle(sheet).backgroundColor, clip: style.backgroundClip || style.webkitBackgroundClip };
          }, id);
          const shown = device === PHONE;
          assert.deepEqual([seen.added, seen.edges, seen.shown], [1, 1, shown], `${id}, ${theme}`);
          if (shown) assert.deepEqual([seen.box, seen.same, seen.clip], [[1, 0, 12], true, 'text'], `${id}, ${theme}`);
          await page.keyboard.press('Escape');
          await page.waitForFunction((id) => !document.getElementById(id).open, id);
        }
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  // Neither the wheel nor a finger, on the dimmed page or on the sheet, scrolls what is behind it.
  test('the page behind an open sheet keeps still', async () => {
    for (const touch of t.engine === 'chromium' ? [false, true] : [false]) { // only Chrome has a way to swipe here
      const s = await openSite(t, touch ? PHONE : { viewport: { width: 1000, height: 700 } }, '10:00');
      try {
        const { page } = s;
        const cdp = touch && await s.context.newCDPSession(page);
        const scroll = async (x, y, by) => {
          if (touch) {
            // A finger's swipes, of 300 pixels at most, which rests before it lifts: nothing scrolls on.
            for (let left = Math.abs(by); left > 0; left -= 300) {
              const way = Math.sign(by) * Math.min(left, 300);
              const finger = (type, moved) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: y - moved }] });
              await finger('touchStart', 0);
              for (let step = 1; step <= 10; step++) await finger('touchMove', way * step / 10);
              await page.waitForTimeout(100);
              await finger('touchEnd');
            }
          } else {
            await page.mouse.move(x, y);
            await page.mouse.wheel(0, by);
          }
          await page.waitForTimeout(300);
        };
        const where = () => page.evaluate(() => [Math.round(scrollY), Math.round(document.getElementById('topbar').getBoundingClientRect().top), document.querySelector('main').getBoundingClientRect().width]);
        await scroll(200, 500, 300);
        await scroll(200, 500, -60); // the bar is in, for the settings button
        const before = await where();
        assert.ok(before[0] > 100, `the page is at ${before[0]}`);
        for (const id of ['settings', 'week', 'news', 'install', 'cs-question']) {
          await page.evaluate((id) => {
            const sheet = document.getElementById(id);
            if (id === 'settings') document.getElementById('open-settings').click();
            else sheet.showModal();
          }, id);
          await page.waitForTimeout(400);
          const { x, y, height, room } = await page.evaluate((id) => {
            const sheet = document.getElementById(id);
            const box = sheet.getBoundingClientRect();
            return { x: box.x + box.width / 2, y: box.y, height: box.height, room: sheet.scrollHeight - sheet.clientHeight };
          }, id);
          await scroll(x, y / 2, 150);
          if (!touch) await scroll(x, y / 2, -150); // a finger pulls the sheet down with it, which closes it
          await scroll(x, y + height / 2, room + 100);
          await scroll(x, y + height / 2, 400); // on, at the sheet's end
          assert.deepEqual(await where(), before, `${id}, touch: ${touch}`);
          const { open, scrolled } = await page.evaluate((id) => ({ open: document.getElementById(id).open, scrolled: document.getElementById(id).scrollTop }), id);
          assert.ok(open && (room <= 1 || scrolled > 0), `${id} closed, or doesn't scroll itself`);
          await page.evaluate((id) => document.getElementById(id).close(), id);
          await page.waitForTimeout(100);
          assert.deepEqual(await where(), before, `${id} closed, touch: ${touch}`);
        }
        await scroll(200, 500, 200);
        assert.ok((await where())[0] > before[0], 'the page no longer scrolls');
        // The day picker is no sheet: the page goes on scrolling behind it.
        await page.evaluate(() => scrollTo(0, 100));
        await page.locator('.when-dock .when-button').click();
        await page.waitForTimeout(400);
        await scroll(100, 300, 150);
        assert.ok((await where())[0] > 100, 'the page keeps still behind the day picker');
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  // What is starred moves, and the page scrolls with it: the visitor didn't scroll.
  test('the top bar keeps still when a dish or a canteen is starred', async () => {
    const s = await openSite(t, { ...PHONE, viewport: { width: 390, height: 600 } }, '10:00');
    try {
      const { page } = s;
      // Taps what find() returns and reports how far the bar and the page moved meanwhile.
      const tap = (find) => page.evaluate(async (find) => {
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const bar = document.getElementById('topbar');
        const top = () => bar.getBoundingClientRect().top;
        const el = (0, eval)(find)();
        await wait(250);
        const [from, y] = [top(), scrollY];
        el.click();
        let most = 0;
        for (const start = performance.now(); performance.now() - start < 900;) {
          await new Promise(requestAnimationFrame);
          most = Math.max(most, Math.abs(top() - from));
        }
        return { from: Math.round(from), most: Math.round(most), scrolled: Math.round(Math.abs(scrollY - y)) };
      }, `(${find})`);
      const still = async (what, find, from) => {
        const seen = await tap(find);
        assert.ok(seen.scrolled > 40, `${what}: the page scrolled only ${seen.scrolled}px`);
        assert.deepEqual([seen.from, seen.most], [from, 0], what);
      };
      const canteen = () => [...document.querySelectorAll('.canteen:not([hidden]) [data-favourite]')];
      await page.evaluate(`window.canteen = ${canteen}`);
      // The bar all the way in, far down the page.
      await page.evaluate(async () => {
        scrollTo(0, 700);
        await new Promise((resolve) => setTimeout(resolve, 250));
        scrollTo(0, 600);
      });
      await still('a favourite canteen', () => { window.star = window.canteen().find((el) => el.getBoundingClientRect().top > 150); return window.star; }, 0);
      await still('no favourite any more', () => window.star, 0);
      // A dish, with the bar partly out.
      await page.evaluate(async () => {
        // The last dish of the third canteen: starred, it goes first.
        const list = [...document.querySelectorAll('.canteen:not([hidden]) .dishes:not([hidden])')].filter((el) => el.offsetParent)[2];
        const dish = [...list.querySelectorAll(':scope > .dish:not([hidden])')].at(-1);
        dish.querySelector('.dish-row, summary').click();
        await new Promise((resolve) => setTimeout(resolve, 1200));
        window.star = dish.querySelector('[data-star]');
        scrollBy(0, -200);
        await new Promise((resolve) => setTimeout(resolve, 250));
        scrollBy(0, 20);
      });
      await still('a starred dish', () => window.star, -20);
      await still('no starred dish any more', () => window.star, -20);
      // It goes on with the page from there.
      await page.evaluate(() => scrollBy(0, 10));
      await page.waitForTimeout(100);
      assert.equal(await page.evaluate(() => Math.round(document.getElementById('topbar').getBoundingClientRect().top)), -30);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  // A canteen starred far down the page becomes the first one. At the very top of the page the
  // bar would have to come in, so the page stays just below it.
  test('a bar that is out stays out when a canteen is starred, until the visitor scrolls up', async () => {
    for (const app of [false, true]) {
      const s = await launch(t, { ...PHONE, viewport: { width: 390, height: 600 }, ...(app && { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148' }) });
      try {
        const { page } = s;
        await s.context.addInitScript((app) => {
          if (app) Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true, configurable: true });
          localStorage.setItem('mp-tips', JSON.stringify({ days: 0, last: '', done: ['welcome', 'fav', 'install'], shown: '', which: '' }));
        }, app);
        await page.goto(`${t.site.url}/`);
        await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
        const seen = await page.evaluate(async () => {
          const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
          // A slow computer may take longer to scroll than any fixed time.
          const until = async (done) => {
            for (const start = performance.now(); !done() && performance.now() - start < 5000;) await new Promise(requestAnimationFrame);
          };
          const bar = document.getElementById('topbar');
          const height = bar.offsetHeight;
          // How much of the bar shows: below the window's top, or behind the clock above it.
          const shows = () => {
            const { bottom } = bar.getBoundingClientRect();
            return Math.round(Math.max(bottom, getComputedStyle(bar).opacity === '0' ? 0 : bottom + (navigator.standalone ? 68 : 0)));
          };
          const during = async (act) => {
            let most = -Infinity;
            act();
            for (const start = performance.now(); performance.now() - start < 700;) {
              await new Promise(requestAnimationFrame);
              most = Math.max(most, shows());
            }
            return most;
          };
          scrollTo(0, 600);
          await until(() => shows() <= 0);
          await wait(300); // the page rests
          const star = [...document.querySelectorAll('.canteen:not([hidden]) [data-favourite]')].find((el) => el.getBoundingClientRect().top > 100);
          const starred = await during(() => star.click());
          const first = document.querySelector('.canteen:not([hidden])').contains(star);
          const top = star.getBoundingClientRect().top;
          const y = scrollY;
          const unstarred = await during(() => star.click());
          const far = scrollY;
          await during(() => star.click());
          const place = () => [Math.round(bar.getBoundingClientRect().bottom), getComputedStyle(bar).opacity];
          scrollBy(0, -20);
          await until(() => `${place()}` === '20,1');
          await wait(300);
          const up = place();
          scrollTo(0, 0);
          await until(() => Math.round(bar.getBoundingClientRect().top) === 0);
          return { height, starred, first, top, y, unstarred, far, up, end: Math.round(bar.getBoundingClientRect().top) };
        });
        const what = `${app ? 'app' : 'phone'}: ${JSON.stringify(seen)}`;
        assert.ok(seen.starred <= 0 && seen.unstarred <= 0, `the bar shows, ${what}`);
        assert.ok(seen.first && seen.top >= 0 && seen.top < 60, `the canteen is not at the top, ${what}`);
        assert.ok(Math.abs(seen.y - seen.height) <= 1 && seen.far > 200, `the page is elsewhere, ${what}`);
        assert.deepEqual([seen.up, seen.end], [[20, '1'], 0], what);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('the top bar keeps still while a dish opens', async () => {
    const s = await openSite(t, undefined, '10:00');
    try {
      const { page } = s;
      await page.evaluate(() => scrollTo(0, 25)); // partly out
      await page.waitForTimeout(300);
      const { least, most, scrolled } = await page.evaluate(async () => {
        const bar = document.getElementById('topbar');
        const rows = [...document.querySelectorAll('.dish-row.has-photo')].filter((row) => row.offsetParent);
        const from = scrollY;
        rows[3].click();
        let [least, most] = [Infinity, -Infinity];
        const start = performance.now();
        while (performance.now() - start < 1200) {
          await new Promise(requestAnimationFrame);
          const top = bar.getBoundingClientRect().top;
          [least, most] = [Math.min(least, top), Math.max(most, top)];
        }
        return { least, most, scrolled: scrollY - from };
      });
      assert.ok(Math.abs(scrolled) > 50, `the page scrolled ${scrolled}px`);
      assert.deepEqual([least, most], [-25, -25]);
      // Then it goes on from there.
      await page.evaluate(() => scrollBy(0, -10));
      await page.waitForTimeout(100);
      assert.equal(await page.evaluate(() => document.getElementById('topbar').getBoundingClientRect().top), -15);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  // On iPhones the content scrolled or bounced within the sheet meanwhile, moving twice as far as
  // the finger. No browser here does that by itself: the test scrolls it.
  test('a sheet pulled down takes its content along, and nothing in it moves on its own', async () => {
    const s = await openSite(t, PHONE, '10:00');
    try {
      const { page } = s;
      assert.deepEqual(await page.$$eval('dialog.sheet', (list) => [...new Set(list.map((el) => getComputedStyle(el).overscrollBehaviorY))]), ['none']);
      await page.click('#open-settings');
      const seen = await page.evaluate(async () => {
        const sheet = document.getElementById('settings');
        const title = sheet.querySelector('.sheet-title');
        const touch = (type, y, cancelable, fingers = 1) => {
          const e = new Event(type, { bubbles: true, cancelable });
          Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : Array(fingers).fill({ clientX: 100, clientY: y }) });
          title.dispatchEvent(e);
        };
        // Until the sheet has opened, closed or gone back: its animation, which holds it, is over.
        const settled = async () => {
          do await new Promise((resolve) => setTimeout(resolve, 50)); while (sheet.getAnimations().length > 0);
        };
        await settled();
        const at = () => [sheet, title].map((el) => el.getBoundingClientRect().top);
        const [from, titleFrom] = at();
        const seen = [];
        touch('touchstart', 200, true);
        for (const [y, scroll] of [[205, 0], [230, 0], [320, 30], [380, 0], [300, 60], [240, 25]]) {
          sheet.scrollTop = scroll; // Safari's own scrolling
          touch('touchmove', y, false); // which it no longer lets the page cancel
          const [top, titleTop] = at();
          seen.push([Math.round(top - from), Math.round(titleTop - titleFrom)]);
        }
        touch('touchend', 0, true);
        await settled();
        const back = sheet.open && Math.round(at()[0] - from);
        // Pulled far enough, it closes.
        touch('touchstart', 200, true);
        for (const y of [230, 300, 400]) touch('touchmove', y, false);
        touch('touchend', 0, true);
        await settled();
        const open = sheet.open;
        // Closed otherwise during a pull, it opens again in its place.
        document.getElementById('open-settings').click();
        await settled();
        touch('touchstart', 200, true);
        touch('touchmove', 230, false);
        document.getElementById('close-settings').click();
        touch('touchmove', 300, false);
        await settled();
        touch('touchmove', 380, false);
        touch('touchend', 0, true);
        document.getElementById('open-settings').click();
        await settled();
        const again = [sheet.open, Math.round(at()[0] - from)];
        // A second finger during a pull: it goes back to its place, and stays there.
        touch('touchstart', 200, true);
        touch('touchmove', 260, false);
        touch('touchstart', 260, true, 2);
        touch('touchmove', 300, false, 2);
        touch('touchend', 0, true);
        await settled();
        return { seen, back, open, again, twoFingers: [sheet.open, Math.round(at()[0] - from)] };
      });
      assert.deepEqual(seen, { seen: [[0, 0], [30, 30], [120, 120], [180, 180], [100, 100], [40, 40]], back: 0, open: false, again: [true, 0], twoFingers: [true, 0] });
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('with a page of the settings open, turning the phone leaves its back and close buttons in reach', async () => {
    const s = await openSite(t, { ...PHONE, viewport: { width: 390, height: 780 } }, '10:00');
    try {
      const { page } = s;
      await page.click('#open-settings');
      await page.click('[data-open-page="hide"]');
      await page.waitForTimeout(500);
      const upright = await page.$eval('#settings', (sheet) => sheet.offsetHeight);
      for (const width of [780, 640]) { // in the middle, and at the bottom
        await page.setViewportSize({ width, height: 390 });
        await page.waitForTimeout(100);
        const box = await page.locator('#settings').boundingBox();
        assert.ok(box.y >= 0 && box.y + box.height <= 391, `${width}px wide, the sheet is at ${JSON.stringify(box)}`);
      }
      await page.setViewportSize({ width: 390, height: 780 });
      await page.waitForTimeout(100);
      assert.equal(await page.$eval('#settings', (sheet) => sheet.offsetHeight), upright);
      await page.click('[data-page="hide"] .sheet-back');
      assert.equal(await page.isVisible('#close-settings'), true);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a closed dish shows two lines of its description, an opened one all of it', async () => {
    const s = await openSite(t, PHONE, '10:00');
    try {
      const { page } = s;
      const dish = page.locator('.dishes:not([hidden]) > .dish:not([hidden])').first();
      // How many lines show, and how many the text takes without a limit.
      const lines = () => dish.evaluate((el) => {
        const description = el.querySelector('.dish-desc');
        const copy = description.cloneNode(true);
        copy.style.cssText = `display: block; position: absolute; -webkit-line-clamp: none; line-clamp: none; width: ${description.clientWidth}px`;
        description.after(copy);
        const line = parseFloat(getComputedStyle(copy).lineHeight);
        const all = Math.round(copy.offsetHeight / line);
        copy.remove();
        return { shown: Math.round(description.offsetHeight / line), all };
      });
      await dish.evaluate((el) => {
        for (const text of el.querySelectorAll('.dish-desc [lang]')) text.textContent = 'Jasmine rice, teriyaki, sweet corn, tamarind sauce, '.repeat(4);
        if (!el.querySelector('.dish-desc [lang]')) el.querySelector('.dish-desc').textContent = 'Jasmine rice, teriyaki, sweet corn, tamarind sauce, '.repeat(4);
      });
      const closed = await lines();
      assert.equal(closed.shown, 2);
      assert.ok(closed.all > 3, `${closed.all} lines`);
      await dish.locator('summary').click();
      await dish.locator('.dish-detail').waitFor();
      await page.waitForTimeout(600);
      const open = await lines();
      assert.equal(open.shown, open.all);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('the note about starred dishes counts none that the settings hide', async () => {
    const s = await openSite(t, PHONE, '10:00');
    try {
      const { page } = s;
      // A meat dish for 8.50, of the third canteen's lunch.
      const name = await page.evaluate(() => {
        const dish = [...document.querySelectorAll('.dishes[data-meal="lunch"] > .dish')].find((d) => d.dataset.diet === 'meat' && Number(d.dataset.student) === 8.5);
        return dish.dataset.name;
      });
      const noteWith = async (settings) => {
        await page.evaluate((value) => localStorage.setItem('mp', JSON.stringify(value)), { star: [name], lang: 'en', ...settings });
        await page.reload();
        await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
        return await page.isVisible('#starred-hits') ? (await page.locator('#starred-hits').innerText()).trim() : '';
      };
      const one = "★ 1 starred dish on this day's menus.";
      assert.equal(await noteWith({}), one);
      assert.equal(await noteWith({ diet: 'vegan' }), '');
      assert.equal(await noteWith({ budget: 7 }), '');
      assert.equal(await noteWith({ budget: 7, overBelow: true }), one, 'shown below the others');
      assert.equal(await noteWith({ hide: ['gluten'] }), '');
      assert.equal(await noteWith({ open: true }), '', 'closed until 11:00');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('on a narrow phone, the settings fit, and small controls can be tapped beside them', async () => {
    const s = await openSite(t, { ...PHONE, viewport: { width: 320, height: 640 }, locale: 'de-CH' }, '10:00');
    try {
      const { page } = s;
      // What a tap this far from the favourite star's middle hits.
      const hit = await page.evaluate(() => {
        const star = document.querySelector('.canteen:not([hidden]) .star');
        star.scrollIntoView({ block: 'center' });
        const box = star.getBoundingClientRect();
        const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
        return [[0, -20], [0, 20], [-20, 0], [16, 0]].map(([dx, dy]) => document.elementFromPoint(x + dx, y + dy)?.closest('button') === star);
      });
      assert.deepEqual(hit, [true, true, true, true]);
      await page.click('.dishes:not([hidden]) > .dish:not([hidden]) summary');
      await page.click('.dish details[open] [data-star]');
      assert.equal((await page.locator('#starred-hits').innerText()).trim(), '★ 1 markiertes Gericht auf den Menüs dieses Tages.');
      await page.click('#open-settings');
      const { wide, out } = await page.evaluate(() => {
        const sheet = document.getElementById('settings');
        const right = document.querySelector('#settings .setting-group > .setting').getBoundingClientRect().right;
        return {
          wide: sheet.scrollWidth - sheet.clientWidth,
          out: [...sheet.querySelectorAll('.switch')].filter((el) => el.checkVisibility() && el.getBoundingClientRect().right > right - 8).map((el) => el.getAttribute('aria-labelledby')),
        };
      });
      assert.ok(wide <= 0, `${wide}px too wide`);
      assert.deepEqual(out, []);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('on a narrow phone, and with text twice as large, nothing overlaps or is cut off', async () => {
    for (const large of [false, true]) {
      const s = await launch(t, { ...PHONE, viewport: { width: large ? 390 : 320, height: 640 }, locale: 'de-CH', bypassCSP: true });
      try {
        const { page } = s;
        await s.context.clock.setFixedTime(zurichAt('15:00'));
        await s.context.addInitScript(() => localStorage.setItem('mp-tips', JSON.stringify({ days: 0, last: '', done: ['welcome', 'fav', 'install'], shown: '', which: '' })));
        await page.goto(`${t.site.url}/?day=tomorrow&meal=lunch`);
        await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
        if (large) await page.addStyleTag({ content: 'html { font-size: 32px !important; }' });
        await page.waitForTimeout(500);
        const seen = await page.evaluate(() => {
          const box = (el) => el.getBoundingClientRect();
          // The longest label there is, beside every title.
          for (const label of document.querySelectorAll('.status')) { label.hidden = false; label.textContent = 'Öffnet Mo. 4. Jan. 11:15'; }
          const overlaps = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
          const heads = [...document.querySelectorAll('.canteen:not([hidden]) .canteen-head')];
          return {
            wide: document.documentElement.scrollWidth - innerWidth,
            settings: box(document.getElementById('open-settings')).right <= innerWidth,
            titles: heads.filter((head) => overlaps(box(head.querySelector('.canteen-name')), box(head.querySelector('.status')))).length,
            hours: [...document.querySelectorAll('.canteen-meta [data-for-meal]:not([hidden])')].filter((el) => box(el).height > 1.9 * parseFloat(getComputedStyle(el).fontSize)).length,
            gap: box(document.querySelector('.when-dock')).left - box(document.querySelector('.today-dock')).right,
          };
        });
        assert.ok(seen.wide <= 0, `the page is ${seen.wide}px too wide`);
        assert.ok(seen.settings, 'the settings button is cut off');
        assert.equal(seen.titles, 0, 'titles under their opening label');
        assert.equal(seen.hours, 0, 'hours broken over two lines');
        if (!large) assert.ok(seen.gap >= 6, `${seen.gap}px between the floating buttons`);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('an address that does not exist leads to the menus, in the visitor\'s language and theme', async () => {
    const s = await launch(t, { ...PHONE, locale: 'de-CH', colorScheme: 'dark' });
    try {
      const { page } = s;
      const answer = await page.goto(`${t.site.url}/nope`);
      assert.equal(answer.status(), 404);
      assert.equal((await page.locator('h1').innerText()).trim(), 'Diese Seite gibt es nicht.');
      assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(0, 0, 0)');
      const title = () => page.locator('.brand').boundingBox();
      const there = await title();
      if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
      await page.click('main a');
      await page.waitForFunction(() => location.pathname === '/' && document.querySelector('.canteen:not([hidden])'));
      assert.equal(there.x, (await title()).x, 'the title stands where it does on the main page');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('every main button is a pill, and the round buttons of a window are the same size', async () => {
    const s = await openSite(t, PHONE, '10:00');
    try {
      const { page } = s;
      const flat = await page.$$eval('.chip', (list) => list.filter((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius) < 100).map((el) => el.id || el.className));
      assert.deepEqual(flat, []);
      await page.click('#open-settings');
      await page.click('[data-open-page="star"]');
      const sizes = await page.$$eval('.sheet-page:not([hidden]) .icon-btn', (list) => list.filter((el) => el.checkVisibility()).map((el) => [el.offsetWidth, el.offsetHeight].join()));
      assert.deepEqual([...new Set(sizes)], ['40,40']);
      assert.ok(sizes.length >= 2);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a starred dish with a long name keeps its cross beside it, and an evening without dinner says so', async () => {
    const s = await openSite(t, { ...PHONE, locale: 'de-CH' }, '10:00');
    try {
      const { page } = s;
      await page.evaluate(() => localStorage.setItem('mp', JSON.stringify({ v: 2, star: ['A dish with a name much too long to fit on a single line of a phone', 'Short'] })));
      await page.reload();
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      await page.click('#open-settings');
      await page.click('[data-open-page="star"]');
      await page.waitForFunction(() => document.querySelectorAll('.star-next').length === 2);
      const rows = await page.$$eval('[data-setting="star"] .choice', (list) => list.map((row) => {
        const [name, mark, next] = ['[data-dish-name]', '.remove-mark', '.star-next'].map((q) => row.querySelector(q).getBoundingClientRect());
        return { beside: mark.left >= name.right - 1, middle: Math.abs((mark.top + mark.bottom) / 2 - (name.top + next.bottom) / 2), gap: next.top - name.bottom };
      }));
      for (const row of rows) assert.ok(row.beside && row.middle < 2 && row.gap < 6, JSON.stringify(rows));
      await page.click('.sheet-page:not([hidden]) .sheet-close');
      await page.waitForFunction(() => !document.getElementById('settings').open);
      const text = () => page.locator('#no-results').innerText();
      // Nothing for dinner at all, as opposed to nothing that matches.
      await page.evaluate(() => {
        for (const list of document.querySelectorAll('.dishes[data-meal="dinner"]')) list.replaceChildren(list.querySelector('.over-budget'));
        document.querySelector('[data-meal-button="dinner"]').click();
      });
      assert.equal((await text()).trim(), 'An diesem Tag gibt es in keiner Mensa Abendessen.');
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

  // iPhones sometimes draw them elsewhere, which no browser here does (see dock.js): that they are
  // placed anew at rest, and that nothing else notices.
  test('on an iPhone, the floating buttons are placed anew after scrolling and typing, but not in use', async () => {
    const s = await launch(t);
    try {
      const { page } = s;
      await page.addInitScript(() => {
        Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
        localStorage.setItem('mp', JSON.stringify({ v: 2, search: true }));
      });
      await page.goto(`${t.site.url}/`);
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      await page.waitForTimeout(500);
      await page.evaluate(() => {
        window.placed = 0;
        new MutationObserver(() => { window.placed += 1; }).observe(document.querySelector('.when-dock'), { attributeFilter: ['style'] });
      });
      const box = () => page.locator('#when').boundingBox();
      const before = await box();
      // placedAfter does something and says how often the buttons were placed anew after it.
      const placedAfter = async (act) => {
        await page.evaluate(() => { window.placed = 0; });
        await act();
        await page.waitForTimeout(700);
        return page.evaluate(() => window.placed);
      };
      assert.equal(await placedAfter(() => page.evaluate(() => window.scrollTo(0, 300))), 1);
      assert.equal(await page.evaluate(() => scrollY), 300, 'the page moved');
      assert.deepEqual(await box(), before);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(500);
      assert.equal(await placedAfter(() => page.fill('#search', 'day')), 0, 'while typing');
      assert.equal(await placedAfter(() => page.evaluate(() => document.activeElement.blur())), 1);
      // Open, the picker stays open.
      await page.click('#when');
      await page.waitForSelector('#when.morphed', { state: 'attached' });
      assert.equal(await placedAfter(() => page.evaluate(() => window.visualViewport.dispatchEvent(new Event('resize')))), 0, 'with the picker open');
      assert.equal(await page.isVisible('#when-panel'), true);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.getElementById('when-panel').hidden);
      assert.equal(await page.evaluate(() => document.querySelector('.when-dock').style.display), '');
      assert.deepEqual(await box(), before);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  // No keyboard comes up here: its size is made up, as the window tells it.
  test('while the keyboard is open, the floating buttons are away, and then back in their place', async () => {
    for (const kind of ['iPhone', 'Android', 'tablet with a keyboard', 'computer']) {
      const options = kind === 'computer' ? DESKTOP : { ...PHONE, ...(kind === 'iPhone' ? { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1' } : {}) };
      const s = await openSite(t, options, '10:00');
      try {
        const { page } = s;
        assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), kind !== 'computer');
        await switchTo(page, s.days[1]); // "Back to today" floats, too
        await page.waitForTimeout(500);
        const seen = () => page.$$eval('#when, #back-today', (list) => list.map((b) => b.checkVisibility({ visibilityProperty: true, opacityProperty: true })));
        const keyboard = (px) => page.evaluate((px) => {
          Object.defineProperty(visualViewport, 'height', { value: innerHeight - px, configurable: true });
          visualViewport.dispatchEvent(new Event('resize'));
        }, px);
        const before = await page.locator('#when').boundingBox();
        assert.deepEqual(await seen(), [true, true]);
        await page.click('#open-search');
        await page.waitForTimeout(200);
        assert.deepEqual(await seen(), kind === 'computer' ? [true, true] : [false, false], kind);
        if (kind === 'iPhone' || kind === 'Android') {
          await keyboard(300);
          await page.keyboard.type('day');
          await page.waitForTimeout(1500);
          assert.deepEqual(await seen(), [false, false], `${kind}, as long as it is open`);
          if (kind === 'iPhone') await page.keyboard.press('Enter'); // else put away by the system, the field stays as it is
          await keyboard(0);
        } else {
          await page.waitForTimeout(1200);
        }
        await page.waitForTimeout(800);
        assert.deepEqual(await seen(), [true, true], `${kind}, afterwards`);
        assert.deepEqual(await page.locator('#when').boundingBox(), before);
        // Away again for the next search, and the picker still opens after it.
        await page.click('#open-search');
        await page.waitForTimeout(900);
        assert.deepEqual(await seen(), [true, true]);
        await page.click('#when');
        await page.waitForFunction(() => document.getElementById('when').classList.contains('morphed'));
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('on iPhones, a tap on the search bar gives it the keyboard without Safari scrolling to it', async () => {
    const s = await launch(t, { ...PHONE });
    try {
      const { page } = s;
      await s.context.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'standalone', { value: false, configurable: true });
        localStorage.setItem('mp-tips', JSON.stringify({ days: 0, last: '', done: ['welcome', 'fav', 'install'], shown: '', which: '' }));
        localStorage.setItem('mp', JSON.stringify({ v: 3, search: true }));
        window.focused = [];
        const { focus } = HTMLElement.prototype;
        HTMLElement.prototype.focus = function (options) {
          window.focused.push([this.id, options?.preventScroll === true]);
          focus.call(this, options);
        };
      });
      await page.goto(`${t.site.url}/`);
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      if (await page.evaluate(() => document.getElementById('news').open)) await page.evaluate(() => document.getElementById('news').close());
      await page.evaluate(() => { window.focused = []; });
      await page.tap('#search');
      assert.deepEqual(await page.evaluate(() => window.focused), [['search', true]]);
      await page.keyboard.type('pasta');
      await page.tap('#search'); // for the cursor: the browser's own
      assert.equal(await page.evaluate(() => window.focused.length), 1);
      assert.equal(await page.inputValue('#search'), 'pasta');
      await page.keyboard.press('Enter');
      await page.tap('#search');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'search');
      await page.keyboard.type('s');
      assert.equal(await page.inputValue('#search'), 'pastas', 'the cursor is where it was');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a swipe over the page puts the keyboard away and moves nothing; the next one scrolls', { skip: t.engine !== 'chromium' }, async () => { // only Chrome has a way to swipe here
    for (const kind of ['iPhone', 'Android', 'tablet with a keyboard']) {
      const s = await openSite(t, { ...PHONE, ...(kind === 'iPhone' ? { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1' } : {}) }, '10:00');
      try {
        const { page } = s;
        const cdp = await s.context.newCDPSession(page);
        const swipe = async (x, y, by) => {
          const finger = (type, moved) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: y - moved }] });
          await finger('touchStart', 0);
          for (let step = 1; step <= 10; step++) await finger('touchMove', by * step / 10);
          await page.waitForTimeout(100);
          await finger('touchEnd');
        };
        const keyboard = (px) => page.evaluate((px) => {
          Object.defineProperty(visualViewport, 'height', { value: innerHeight - px, configurable: true });
          visualViewport.dispatchEvent(new Event('resize'));
        }, px);
        const now = () => page.evaluate(() => ({ y: Math.round(scrollY), bar: Math.round(document.querySelector('.topbar').getBoundingClientRect().top), typing: document.activeElement.id === 'search', query: document.querySelector('#search').value }));
        await page.click('#open-search');
        if (kind !== 'tablet with a keyboard') await keyboard(300);
        await page.keyboard.type('a');
        await page.waitForTimeout(1200);
        if (kind === 'tablet with a keyboard') { // nothing to put away
          await swipe(200, 350, 200);
          assert.ok((await now()).y > 100, kind);
          continue;
        }
        await swipe(200, 100, 40); // on the search bar: the text's own
        await swipe(200, 350, 200);
        assert.deepEqual(await now(), { y: 0, bar: 0, typing: false, query: 'a' }, kind);
        await keyboard(0);
        await page.waitForTimeout(600);
        await swipe(200, 500, 300);
        await page.waitForTimeout(200);
        const after = await now();
        assert.ok(after.y > 200 && after.bar < -40, `${kind}: ${JSON.stringify(after)}`);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  // The keyboard covers the page's window, and what is left of the screen moves in it (its offsetTop).
  test('while the keyboard is open, the top bar stays at the top of the screen, however it is scrolled', async () => {
    for (const openAll of [false, true]) {
      const s = await openSite(t, { ...PHONE, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1' }, '10:00');
      try {
        const { page } = s;
        if (openAll) {
          await page.evaluate(() => localStorage.setItem('mp', JSON.stringify({ v: 2, openAll: true })));
          await page.reload();
          await page.waitForFunction(() => document.documentElement.hasAttribute('data-open-all') && !document.documentElement.classList.contains('loading'));
        }
        const screen = (offsetTop, height, rest = 300) => page.evaluate(([offsetTop, height]) => {
          Object.defineProperty(visualViewport, 'offsetTop', { value: offsetTop, configurable: true });
          Object.defineProperty(visualViewport, 'height', { value: height || innerHeight, configurable: true });
          for (const type of ['resize', 'scroll']) visualViewport.dispatchEvent(new Event(type));
        }, [offsetTop, height]).then(() => page.waitForTimeout(rest));
        const barTop = () => page.evaluate(() => Math.round(document.querySelector('.topbar').getBoundingClientRect().top));
        await page.click('#open-search');
        await page.waitForTimeout(700); // opened: that measures the bar again
        for (const [offset, y] of [[0, 0], [120, 0], [300, 0], [300, 400], [300, 900], [180, 700], [300, 700], [0, 0]]) {
          await page.evaluate((y) => scrollTo(0, y), y);
          await screen(offset, 400);
          assert.equal(await barTop(), offset, `${offset} px into the window, page at ${y}, every dish open: ${openAll}`);
        }
        // Moved up and back at once, as Safari does it for a tap: the bar doesn't go along.
        for (const offset of [80, 160, 60, 0]) {
          await screen(offset, 400, 30);
          assert.equal(await barTop(), 0);
        }
        // A title, with every dish open, sticks right under it.
        if (openAll) {
          await page.evaluate(() => scrollTo(0, 500));
          await screen(300, 400);
          const { bar, heads } = await page.evaluate(() => ({
            bar: document.querySelector('.topbar').getBoundingClientRect().bottom,
            heads: [...document.querySelectorAll('.canteen-head')].map((head) => head.getBoundingClientRect().top),
          }));
          assert.ok(heads.some((top) => Math.abs(top - bar) <= 2.5), `${bar}: ${heads}`);
        }
        // Typing goes on from there, and once the keyboard is away the bar goes with the page again.
        await page.evaluate(() => scrollTo(0, 500));
        await screen(300, 400);
        await page.keyboard.press('Enter');
        await screen(0);
        await page.waitForTimeout(600);
        assert.equal(await barTop(), 0);
        await page.evaluate(() => scrollTo(0, 1100));
        await page.waitForTimeout(300);
        assert.ok(await barTop() < -50);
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
        const img = document.querySelector('.dish details[open] .photo');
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
      await s.page.waitForSelector('.dish details[open] [data-share]');
      await s.page.click('.dish details[open] [data-share]');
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
        const d = [...document.querySelectorAll('.dish')].find((dish) => dish.dataset.name === n && dish.querySelector('.dish details[open]'));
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

  test('a dropdown in place of buttons looks like them: their text size and height, and the option chosen', async () => {
    const s = await launch(t, { ...PHONE, locale: 'de-CH' });
    try {
      const { page } = s;
      await page.addInitScript(() => { if (!localStorage.getItem('mp')) localStorage.setItem('mp', JSON.stringify({ v: 2, price: 'staff' })); });
      await page.goto(`${t.site.url}/`);
      await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
      await page.click('#open-settings');
      const look = () => page.evaluate(() => {
        const wrap = document.querySelector('[data-setting="price"] + .select-wrap');
        const buttons = document.querySelector('.segmented[data-setting="lang"]');
        const size = (el) => parseFloat(getComputedStyle(el).fontSize);
        const shown = wrap.querySelector('.select-shown');
        return {
          text: shown.textContent, visible: wrap.checkVisibility(), sameSize: size(shown) === size(buttons.querySelector('button')),
          taller: Math.abs(wrap.offsetHeight - buttons.offsetHeight), value: wrap.querySelector('select').value,
        };
      });
      const before = await look();
      assert.ok(before.taller <= 1, JSON.stringify(before));
      assert.deepEqual({ ...before, taller: 0 }, { text: 'Mitarbeitende', visible: true, sameSize: true, taller: 0, value: 'staff' });
      await page.selectOption('[data-setting="price"] + .select-wrap select', 'student');
      assert.equal((await look()).text, 'Studierende');
      assert.equal(await page.getAttribute('[data-setting="price"] [value="student"]', 'aria-pressed'), 'true');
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
        await s.page.waitForFunction(() => document.querySelector('.dish details[open] .actions'));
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

  test('a link to a dish the settings hide says so and can show it anyway; one of a passed day says that', async () => {
    const s = await openSite(t, undefined, '10:00');
    try {
      const { page } = s;
      const { url, id } = await page.evaluate(() => {
        const dish = document.querySelector('.canteen:not([hidden]) .dish[data-diet="meat"]');
        const card = dish.closest('.canteen').dataset.id;
        // The id as the page makes it (see dishID in share.js).
        let h = 0x811c9dc5;
        for (const b of new TextEncoder().encode(`${card}\n${dish.dataset.nameDe}\n${dish.dataset.name}`)) h = Math.imul(h ^ b, 0x01000193);
        window.wanted = dish.dataset.name;
        return { id: card, url: `/?day=DAY&meal=${dish.closest('.dishes').dataset.meal}&dish=${(h >>> 0).toString(16).padStart(8, '0')}#${card}` };
      });
      await page.evaluate(() => localStorage.setItem('mp', JSON.stringify({ v: 2, diet: 'vegan' })));
      // The days' links have the meal now, as the address does.
      const nextDay = async () => {
        await page.click('#when');
        await page.click(`.cal a[href*="day=${s.days[1]}"]`);
        await page.waitForFunction((day) => document.body.dataset.date === day && !document.documentElement.classList.contains('loading'), s.days[1]);
      };
      const go = async (day) => {
        await page.goto(t.site.url + url.replace('DAY', day));
        await page.waitForFunction(() => !document.documentElement.classList.contains('loading') && !location.hash);
      };
      await go(s.days[0]);
      const note = page.locator('.shared-note');
      assert.equal(await note.innerText(), 'Your settings hide the dish of this link. Show it anyway');
      assert.equal(await page.locator('.dish details[open]').count(), 0);
      await note.locator('button').click();
      await page.waitForSelector(`.canteen[data-id="${id}"] .dish[data-diet="meat"] details[open]`);
      assert.equal(await note.count(), 0);
      assert.deepEqual(await page.$$eval('.dish', (d) => d.filter((x) => !x.hidden && x.dataset.diet !== 'vegan').length), 1, 'only that one more');
      // Another day: the settings count again.
      await nextDay();
      assert.equal(await page.$$eval('.dish', (d) => d.filter((x) => !x.hidden && x.dataset.diet !== 'vegan').length), 0);

      // A link of a day that has passed.
      await page.evaluate(() => localStorage.setItem('mp', JSON.stringify({ v: 2 })));
      await go('2026-01-05');
      assert.match(await note.innerText(), /^This link was for Monday,? 5 January\. Showing \w+,? \d+ \w+\.$/);
      assert.equal(await page.evaluate(() => /was=|dish=/.test(location.search)), false);
      await nextDay();
      assert.equal(await note.count(), 0);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('sorting by distance stays on when the location is not found just now, and goes off when refused', async () => {
    const s = await openSite(t);
    try {
      const { page } = s;
      for (const [code, stays, text] of [[3, true, /tried again/], [2, true, /tried again/], [1, false, /turned off/]]) {
        await page.evaluate(() => localStorage.setItem('mp', JSON.stringify({ v: 2, near: true })));
        await page.addInitScript((c) => {
          navigator.geolocation.getCurrentPosition = (_, failed) => setTimeout(() => failed({ code: c, PERMISSION_DENIED: 1 }), 50);
        }, code);
        await page.reload();
        await page.waitForFunction(() => !document.getElementById('near-error').hidden);
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.mp).near), stays, `code ${code}`);
        assert.match(await page.locator('#near-error').evaluate((el) => el.textContent), text);
      }
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('on a phone, a star tapped twice looks as before', async () => {
    const s = await openSite(t);
    try {
      const star = s.page.locator('.canteen:not([hidden]) [data-favourite]').first();
      const colour = () => star.evaluate((el) => getComputedStyle(el).color);
      const before = await colour();
      for (const on of ['true', 'false']) {
        await star.tap();
        await s.page.waitForTimeout(700); // the canteens move, the colour fades
        assert.equal(await star.getAttribute('aria-pressed'), on);
      }
      assert.equal(await colour(), before);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
