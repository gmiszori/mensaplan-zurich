// The admin page (internal/admin): its parts, of which one shows at a time, the charts drawn from
// /admin/data.json, the refreshes as rows of blocks, and its buttons.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESKTOP, PHONE, food2050Canteens, inEachBrowser, launch } from './helpers.mjs';

const load = '[data-timeline="minutes"]';
const info = (page) => page.textContent(`${load} .tl-info`);
// Every menu page on FOOD2050, in the order of the refreshes' parts. In the test site's latest
// refresh the second one failed (see recordRuns in ../site/main.go).
const menuPages = food2050Canteens.flatMap((canteen) => canteen.food2050.map(({ meal }) => ({ canteen: canteen.name, meal })));
const failing = menuPages[1].canteen;
const PARTS = ['overview', 'visitors', 'features', 'menus', 'data', 'server'];
// go opens a part or section of the page, once the charts are drawn.
const go = async (page, url, hash = '') => {
  await page.goto(`${url}/admin${hash}`);
  await page.waitForFunction(() => document.querySelector('#refresh-days .cell'));
};
const shown = (page) => page.$$eval('.part', (parts) => parts.filter((p) => p.checkVisibility()).map((p) => p.id));
// drag takes the slider at one place, as a part of its width, and lets go of it at another.
const drag = async (slide, from, to) => {
  const box = await slide.boundingBox();
  const mouse = slide.page().mouse;
  const at = (part) => [box.x + 28 + part * (box.width - 56), box.y + box.height / 2];
  await mouse.move(...at(from));
  await mouse.down();
  await mouse.move(...at((from + to) / 2));
  await mouse.move(...at(to));
  await mouse.up();
};
const wider = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const pressed = (page) => page.$$eval(`${load} button[data-span]`, (buttons) => buttons.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.dataset.span));

inEachBrowser((t) => {
  test('one part of the page shows at a time, and links lead to parts and sections', async () => {
    for (const device of [DESKTOP, PHONE]) {
      const s = await launch(t, device);
      try {
        await go(s.page, t.site.url);
        assert.deepEqual(await shown(s.page), ['overview']);
        for (const part of PARTS) {
          await s.page.click(`.tabs a[href="#${part}"]`);
          await s.page.waitForFunction((id) => document.getElementById(id).checkVisibility(), part);
          assert.deepEqual(await shown(s.page), [part]);
          assert.deepEqual(await s.page.$$eval('.tabs a[aria-current="page"]', (all) => all.map((a) => a.hash)), [`#${part}`]);
          assert.equal(await s.page.evaluate(() => scrollY), 0);
          assert.equal(await wider(s.page), 0, `${part} is wider than the screen`);
        }
        // Back leads to the part before.
        await s.page.goBack();
        await s.page.waitForFunction(() => document.getElementById('data').checkVisibility());
        // A link to a section opens its part, and stops below the top bar.
        await s.page.click('.tabs a[href="#overview"]');
        for (const [link, part] of [['h-refresh', 'menus'], ['h-load', 'server']]) {
          await s.page.click(`#overview a[href="#${link}"]`);
          await s.page.waitForFunction((id) => document.getElementById(id).checkVisibility(), part);
          assert.deepEqual(await shown(s.page), [part]);
          const at = await s.page.evaluate((id) => ({ section: document.getElementById(id).getBoundingClientRect().top, bar: document.querySelector('.topbar').getBoundingClientRect().bottom }), link);
          assert.ok(at.section >= at.bar && at.section < device.viewport.height, `${link} is at ${at.section}, the top bar ends at ${at.bar}`);
          await s.page.click('.tabs a[href="#overview"]');
        }
        // Opened with an address: that part, and the first for one that isn't there (any more).
        await go(s.page, t.site.url, '#h-photos');
        assert.deepEqual(await shown(s.page), ['menus']);
        await s.page.goto('about:blank');
        await go(s.page, t.site.url, '#manage');
        assert.deepEqual(await shown(s.page), ['overview']);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('without JavaScript, the page shows all its parts', async () => {
    const s = await launch(t, { ...DESKTOP, javaScriptEnabled: false });
    try {
      await s.page.goto(`${t.site.url}/admin`);
      for (const part of PARTS) assert.ok(await s.page.locator(`#${part} .panel`).first().isVisible(), part);
    } finally {
      await s.close();
    }
  });

  test('the admin charts zoom and scroll together, and show the values pointed at', async () => {
    const s = await launch(t, DESKTOP);
    try {
      await go(s.page, t.site.url, '#visitors');
      const drawn = async (charts) => {
        for (const chart of charts) assert.equal(await s.page.locator(`${chart} .plot svg`).count(), 1, `${chart} isn't drawn`);
      };
      await s.page.waitForSelector('[data-chart="browsers"] .plot svg');
      await drawn(['[data-chart="browsers"]', '[data-chart="usageRequests"]', '[data-chart="firstOpen"]', '#weekdays']);
      await s.page.click('.tabs a[href="#overview"]');
      await s.page.waitForSelector('#requests24 .plot svg');
      await drawn(['#days30', '#this-week', '#requests24']);
      assert.ok(await s.page.locator('.spark > :first-child').count() >= 6, 'the tiles have no charts');
      await s.page.click('.tabs a[href="#server"]');
      await s.page.waitForSelector('[data-chart="cpu"] .plot svg');
      await drawn(['requests', 'errors', 'page', 'memory', 'cpu', 'storage'].map((c) => `[data-chart="${c}"]`));
      assert.deepEqual(await pressed(s.page), ['1440']);
      // Three charts side by side: as many bars as fit at 3px or more.
      assert.match(await info(s.page), /each bar or point: (10|30) minutes/);

      await s.page.click(`${load} button[data-span="60"]`);
      await s.page.waitForFunction(() => document.querySelector('[data-timeline="minutes"] .tl-info').textContent.includes('1 minute'));
      assert.deepEqual(await pressed(s.page), ['60']);

      // Dragging a chart to the right shows earlier minutes, in all the charts.
      const plot = await s.page.locator(`${load} [data-chart="requests"] .plot`).boundingBox();
      const before = await info(s.page);
      await s.page.mouse.move(plot.x + plot.width / 2, plot.y + 90);
      await s.page.mouse.down();
      await s.page.mouse.move(plot.x + plot.width / 2 + 150, plot.y + 90, { steps: 4 });
      await s.page.mouse.up();
      await s.page.waitForFunction((b) => document.querySelector('[data-timeline="minutes"] .tl-info').textContent !== b, before);
      assert.deepEqual(await pressed(s.page), [], 'still marked as the last hour');

      // Pointing at a minute shows its values in every chart, for the same time.
      await s.page.mouse.move(plot.x + plot.width - 20, plot.y + 90);
      const readouts = await s.page.$$eval(`${load} .readout .when`, (els) => els.map((el) => el.textContent));
      assert.equal(readouts.length, 5);
      assert.ok(readouts.every((r) => r === readouts[0] && !r.startsWith('latest')), JSON.stringify(readouts));

      // Zooming out: twice the time, around the same middle.
      const zoomed = await info(s.page);
      await s.page.click(`${load} button[data-zoom="2"]`);
      await s.page.waitForFunction((b) => document.querySelector('[data-timeline="minutes"] .tl-info').textContent !== b, zoomed);
      const [from, to] = (await info(s.page)).match(/\d\d:\d\d/g).map((hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3)));
      assert.ok([120, 121].includes((to - from + 1440) % 1440), await info(s.page));
      await s.page.click(`${load} button[data-span="10080"]`);
      // As many bars as fit at 3px or more: hours or three hours, by the charts' width.
      await s.page.waitForFunction(() => /each bar or point: (1|3|6) hours?$/.test(document.querySelector('[data-timeline="minutes"] .tl-info').textContent));
      assert.deepEqual(await pressed(s.page), ['10080']);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('every feature has its share and its chart, and pointing at a day shows it in all of them', async () => {
    for (const device of [DESKTOP, PHONE]) {
      const s = await launch(t, device);
      try {
        await go(s.page, t.site.url, '#features');
        await s.page.waitForSelector('#features [data-field="errors"] .plot svg');
        const charts = s.page.locator('#features [data-chart="feature"]');
        const n = await charts.count();
        assert.ok(n >= 28, `${n} features`);
        assert.equal(await s.page.locator('#features .plot svg').count(), n);
        const ids = await s.page.$$eval('#features clipPath', (all) => all.map((el) => el.id));
        assert.equal(new Set(ids).size, n, 'charts share a clip path');
        const feature = (field) => s.page.locator(`#features [data-field="${field}"]`);
        // Yesterday's reports of the test site say nothing but their number.
        assert.equal(await feature('app').locator('.feature-now').textContent(), '0% ±0');
        // The test site's one report today was in English: all of today's bar.
        const legend = (field) => feature(field).locator('.legend li').evaluateAll((items) => items.map((li) => li.textContent).join(' | '));
        assert.equal(await legend('lang'), 'en100% · 1 | de0% · 0');
        assert.equal((await legend('stars')).split(' | ').length, 6);
        // Each value of an amount has a colour of its own.
        // Found and read in one step: the page draws its charts again when new data comes, and a
        // rect no longer on the page has no colour.
        const colours = await s.page.evaluate(() => [...document.querySelectorAll('#features [data-field="stars"] .legend rect')].map((el) => getComputedStyle(el).fill));
        assert.equal(new Set(colours).size, 6, colours.join());
        if (device === DESKTOP) {
          const box = await feature('lang').locator('.plot').boundingBox();
          await s.page.mouse.move(box.x + box.width / 2, box.y + 50);
          await s.page.waitForFunction(() => !document.querySelector('#features [data-field="lang"] .readout').textContent.startsWith('latest'));
          const when = await s.page.$$eval('#features .readout .when', (all) => all.map((el) => el.textContent));
          assert.equal(when.length, n);
          assert.equal(new Set(when).size, 1, 'the charts show different days');
        }
        await s.page.click('#features button[data-span="14"]');
        await s.page.waitForFunction(() => document.querySelector('#features button[data-span="14"]').getAttribute('aria-pressed') === 'true');
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('pointing at a chart moves no other', async () => {
    for (const viewport of [{ width: 390, height: 844 }, { width: 820, height: 1180 }, { width: 1440, height: 900 }]) {
      const s = await launch(t, { viewport });
      try {
        // Page loads only on some of the minutes, and none lately: some readouts are empty at first.
        await s.page.context().route('**/admin/data.json', async (route) => {
          const response = await route.fetch();
          const data = await response.json();
          data.minutes.page = data.minutes.page.map(() => null);
          data.minutes.requests = data.minutes.requests.map((_, i) => (i % 700 < 60 ? 1000 : i % 3));
          await route.fulfill({ response, json: data });
        });
        await go(s.page, t.site.url);
        for (const part of ['overview', 'visitors', 'features', 'server']) {
          await s.page.click(`.tabs a[href="#${part}"]`);
          await s.page.waitForFunction((id) => [...document.querySelectorAll(`#${id} .plot`)].every((el) => el.querySelector('svg')), part);
          const moved = await s.page.evaluate(async (id) => {
            const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            await frames();
            const plots = [...document.querySelectorAll(`#${id} .plot`)];
            const tops = () => plots.map((el) => Math.round(el.getBoundingClientRect().top + scrollY));
            const before = tops().join();
            const out = new Set();
            for (const [i, el] of plots.entries()) {
              if (id === 'features' && i % 9) continue; // all of them show the day pointed at in one
              const box = el.getBoundingClientRect();
              for (let k = 0; k <= 4; k++) {
                el.dispatchEvent(new PointerEvent('pointermove', { clientX: box.left + 48 + (k / 4) * (box.width - 56), clientY: box.top + 40, pointerType: 'mouse' }));
                await frames();
                if (tops().join() !== before) out.add(el.getAttribute('aria-label'));
              }
              el.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
              await frames();
            }
            return [...out];
          }, part);
          assert.deepEqual(moved, [], `${part}, ${viewport.width}px wide`);
        }
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test("small loads show in the CPU's chart, and the last refresh's bars are as high as they took", async () => {
    const s = await launch(t, DESKTOP);
    try {
      // Half a percent at most, and refreshes of 10, 20 and 40 seconds, one of a single canteen.
      await s.page.context().route('**/admin/data.json', async (route) => {
        const response = await route.fetch();
        const data = await response.json();
        data.minutes.cpu = data.minutes.cpu.map((_, i) => (i % 50 ? 0.02 : 0.1));
        const { runs } = data.refreshes;
        data.refreshes.runs = runs.slice(0, 4).map((run, i) => ({ ...run, seconds: [10, 20, 1, 40][i], all: i !== 2 }));
        await route.fulfill({ response, json: data });
      });
      await go(s.page, t.site.url);
      const bars = await s.page.$$eval('[data-spark="refreshes"] .run', (all) => all.map((el) => Number(el.getAttribute('height'))));
      assert.equal(bars.length, 3, 'a refresh of one canteen is among them');
      assert.ok(Math.abs(bars[1] / bars[0] - 2) < 0.05 && Math.abs(bars[2] / bars[0] - 4) < 0.05, bars.join());
      await s.page.click('.tabs a[href="#server"]');
      await s.page.waitForSelector('[data-chart="cpu"] .plot svg');
      const labels = await s.page.$$eval('[data-chart="cpu"] .plot text', (all) => all.map((el) => el.textContent).filter((text) => text.endsWith('%')));
      assert.deepEqual(labels, ['0%', '0.025%', '0.05%']);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('pointing at a refresh shows it, and a click keeps it shown until the next', async () => {
    const s = await launch(t, DESKTOP);
    try {
      await go(s.page, t.site.url, '#menus');
      const heading = () => s.page.textContent('#refresh-detail h3');
      const marked = (name) => s.page.$$eval(`#menus .cell.${name}`, (all) => [...new Set(all.map((c) => c.dataset.at))]);
      const tip = s.page.locator('.cell-tip');
      const latest = await heading();
      const eth = s.page.locator('[data-history="eth"] .cell');
      const failed = eth.locator('xpath=self::*[contains(@class, "critical")]').last(); // the refresh before the latest
      const at = await failed.getAttribute('data-at');
      const y = await s.page.evaluate(() => scrollY);

      // Pointed at: in every row with dashes, its result beside it, and its details below.
      await failed.hover();
      assert.deepEqual(await marked('pointed'), [at]);
      assert.deepEqual(await marked('on'), []);
      assert.equal(await s.page.locator('#live-fetch .cell.pointed').first().evaluate((c) => getComputedStyle(c).outlineStyle), 'dashed');
      assert.match(await tip.textContent(), /took 30 s.*ETH \(all canteens\) failed: eth: english menus/);
      const box = await tip.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= DESKTOP.viewport.width && box.y >= 0, JSON.stringify(box));
      const shownNow = await heading();
      assert.notEqual(shownNow, latest);
      await s.page.locator('#h-fetch').hover();
      assert.equal(await tip.isVisible(), false);
      assert.deepEqual(await marked('pointed'), []);
      assert.equal(await heading(), latest);

      // Clicked: kept, without the page moving, also in another part; others can still be pointed at.
      await failed.click();
      assert.equal(await s.page.evaluate(() => scrollY), y);
      await s.page.click('.tabs a[href="#server"]');
      await s.page.click('.tabs a[href="#menus"]');
      await s.page.locator('#h-fetch').hover();
      assert.deepEqual(await marked('on'), [at]);
      assert.match(await heading(), /kept shown$/);
      const other = eth.last();
      await other.hover();
      assert.deepEqual(await marked('pointed'), [await other.getAttribute('data-at')]);
      assert.deepEqual(await marked('on'), [at]);
      assert.match(await heading(), /latest/);
      await s.page.locator('#h-fetch').hover();
      assert.match(await heading(), /kept shown$/);
      // Clicked again: back to the latest.
      await failed.click();
      await s.page.locator('#h-fetch').hover();
      assert.equal(await heading(), latest);

      // On the overview too: there it names what went wrong anywhere, and leads to the details.
      await s.page.click('.tabs a[href="#overview"]');
      await s.page.locator(`#latest-refreshes .cell[data-at="${at}"]`).hover();
      assert.match(await tip.textContent(), /ETH \(all canteens\) failed/);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('on a phone, a tap in a source\'s row leads to the details of the refresh', async () => {
    const s = await launch(t, PHONE);
    try {
      await go(s.page, t.site.url, '#menus');
      const cell = s.page.locator('[data-history="eth"] .cell').last();
      const at = await cell.getAttribute('data-at');
      await cell.tap();
      await s.page.waitForFunction(() => location.hash === '#h-refresh');
      assert.equal(await s.page.locator('#refresh-days .cell[aria-pressed="true"]').getAttribute('data-at'), at);
      assert.equal(await s.page.locator('.cell-tip').isVisible(), false);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('the saved menus can be read by day, and searched', async () => {
    for (const device of [DESKTOP, PHONE]) {
      const s = await launch(t, device);
      try {
        const asked = [];
        s.page.on('request', (request) => { if (request.url().includes('/admin/saved.json')) asked.push(new URL(request.url()).search); });
        await go(s.page, t.site.url);
        assert.deepEqual(asked, [], 'fetched before they are looked at');
        await s.page.click('.tabs a[href="#data"]');
        const note = (text) => s.page.waitForFunction((want) => document.querySelector('.saved-note').textContent.includes(want), text);
        // Today: four canteens with three dishes for lunch and two for dinner.
        await note('20 dishes in 4 canteens, from the menus the site shows');
        const day = () => s.page.inputValue('#saved input[type="date"]');
        const today = await day();
        await s.page.locator('.saved-list summary').nth(1).click();
        const facts = await s.page.locator('.saved-list details[open] dl').textContent();
        assert.match(facts, /WithWith a side of test data.*Allergensgluten.*Prices7\.50 students, 9\.00 staff, 11\.50 others.*energy 130\.4 kcal/);
        // One canteen of them, without asking again.
        const before = asked.length;
        await s.page.selectOption('.saved-canteen', { index: 1 });
        await note('5 dishes in 1 canteen,');
        assert.equal(asked.length, before);
        await s.page.selectOption('.saved-canteen', '');
        // Back to the first day saved, which only the archive has.
        const back = s.page.locator('[data-day-step="-1"]');
        for (let i = 0; i < 20 && await back.isEnabled(); i++) {
          const from = await day();
          await back.click();
          await s.page.waitForFunction((d) => document.querySelector('#saved input[type="date"]').value !== d && !document.querySelector('#saved.loading'), from);
        }
        await note('from the archive');
        assert.ok(await day() < today);
        assert.equal(await back.isDisabled(), true);

        // Every dish ever saved: the one of last week, and the days it was served.
        await s.page.click('[data-list="dishes"]');
        await note('different dishes');
        await s.page.fill('.saved-find', 'WEEK last');
        await note('1 different dish,');
        assert.equal(await s.page.locator('.saved-dishes > li').count(), 1);
        assert.match(await s.page.locator('.saved-dishes summary').textContent(), /^last week\d+×$/);
        await s.page.locator('.saved-dishes summary').click();
        const served = s.page.locator('.served button').last();
        const date = await served.getAttribute('data-day');
        assert.equal(await wider(s.page), 0);
        await served.click();
        await note('from the archive');
        assert.equal(await day(), date);
        await s.page.click('[data-list="dishes"]');
        await s.page.fill('.saved-find', '<b>nothing');
        await note('No dish found.');

        // Without an answer it says so.
        await s.page.context().route('**/admin/saved.json*', (route) => route.abort());
        await s.page.fill('.saved-find', 'x');
        await note('did not answer');
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('the refreshes are blocks, and a click on one shows what it did', async () => {
    const s = await launch(t, DESKTOP);
    try {
      await go(s.page, t.site.url, '#menus');
      const days = s.page.locator('#refresh-days button.cell');
      const n = await days.count();
      assert.ok(n >= 45, `${n} refreshes`); // the test site begins with 45
      const detail = () => s.page.$eval('#refresh-detail', (el) => [...el.querySelectorAll('h3, li, p')].map((line) => line.textContent.trim()));
      const chosen = () => s.page.$$eval('#refresh-days .cell', (all) => all.flatMap((c, i) => (c.getAttribute('aria-pressed') === 'true' ? [i] : [])));
      // The newest day is on top, its latest refresh at the end of its row: shown until another is
      // chosen. One menu page had no dishes and the next one failed.
      const newest = await s.page.$$eval('#refresh-days .run-day:first-child .cell', (all) => all.length - 1);
      assert.deepEqual(await chosen(), [newest]);
      const { canteen, meal } = menuPages[0];
      let lines = await detail();
      assert.match(lines[0], /^\w{3} \d\d\.\d\d\. \d\d:\d\d latest, took 30 s$/);
      assert.deepEqual(lines.slice(1), [
        'ETH portion weights 230 of 242 ETH dishes', `${canteen} · ${meal} no dishes in any week`, `${failing} · ${menuPages[1].meal} failed: 503 Service Unavailable`,
        `${menuPages.length} parts ok`, "Dishes' details: 122 read, 204 from the cache, 0 failed",
      ]);
      assert.equal(await days.nth(newest).evaluate((c) => c.classList.contains('critical')), true);
      assert.match(await days.nth(newest).getAttribute('aria-label'), new RegExp(`^\\d\\d:\\d\\d: .*${failing}.* failed`));

      // The one before: ETH failed, with a long error. The buttons step through them all.
      const step = (way) => s.page.click(`.refresh-steps [data-step="${way}"]`);
      assert.equal(await s.page.locator('.refresh-steps [data-step="1"]').isDisabled(), true);
      await step(-1);
      lines = await detail();
      assert.ok(!lines[0].includes('latest'), lines[0]);
      assert.match(lines[1], /^ETH \(all canteens\) failed: eth: english menus: .* \(the end\)$/);
      assert.equal(await wider(s.page), 0, 'a long error makes the page wider');
      // It is marked in the sources' rows too.
      assert.equal(await s.page.locator('[data-history="eth"] .cell.on.critical').count(), 1);
      await step(1);
      assert.match((await detail())[0], /latest/);

      // A click on a block, and the arrow keys in a row.
      await s.page.locator('#refresh-days .run-day').nth(1).locator('.cell').first().click();
      assert.match((await detail()).join(), /parts ok/);
      await s.page.keyboard.press('ArrowRight');
      const focused = await s.page.evaluate(() => document.activeElement.dataset.at);
      assert.equal(focused, await s.page.locator('#refresh-days .run-day').nth(1).locator('.cell').nth(1).getAttribute('data-at'));
      await s.page.keyboard.press('Enter');
      assert.equal(await s.page.locator('#refresh-days .cell[aria-pressed="true"]').getAttribute('data-at'), focused);
      // Only one block in each row can be reached with the tab key.
      assert.deepEqual(await s.page.$$eval('#refresh-days .cells', (rows) => rows.map((r) => r.querySelectorAll('[tabindex="0"]').length).filter((k) => k !== 1)), []);

      // A source's row says how it did, and shows the refresh.
      const row = s.page.locator('.target[data-failed]');
      assert.match(await row.locator('.recent').textContent(), /^· 1× failed in 7 days$/);
      await row.locator('.cell.critical').last().click();
      assert.match((await detail())[0], /latest/);
      // So does a block on the overview.
      await s.page.click('.tabs a[href="#overview"]');
      assert.ok((await s.page.locator('#latest-refreshes .run-day').count()) <= 3);
      const block = s.page.locator('#latest-refreshes .cell').nth(newest ? newest - 1 : newest + 1);
      const at = await block.getAttribute('data-at');
      await block.click();
      await s.page.waitForFunction(() => document.getElementById('menus').checkVisibility());
      assert.equal(await s.page.locator('#refresh-days .cell[aria-pressed="true"]').getAttribute('data-at'), at);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('on a phone, every refresh can be tapped, and stepped to', async () => {
    const s = await launch(t, PHONE);
    try {
      await go(s.page, t.site.url, '#h-refresh');
      const blocks = s.page.locator('#refresh-days .run-day').nth(1).locator('.cell');
      const box = await blocks.first().boundingBox();
      assert.ok(box.width >= 7, `a block is ${box.width}px wide`);
      await blocks.first().tap();
      assert.equal(await blocks.first().getAttribute('aria-pressed'), 'true');
      const before = await s.page.textContent('#refresh-detail h3');
      const button = s.page.locator('.refresh-steps [data-step="1"]');
      const size = await button.boundingBox();
      assert.ok(size.width >= 36 && size.height >= 36, 'the button is small');
      await button.tap();
      assert.notEqual(await s.page.textContent('#refresh-detail h3'), before);
      assert.equal(await wider(s.page), 0);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('the weekday charts show this week and the averages, and the days behind them', async () => {
    const s = await launch(t, DESKTOP);
    try {
      await go(s.page, t.site.url, '#visitors');
      await s.page.waitForSelector('#weekdays .plot svg');
      const names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
      const today = await s.page.evaluate(() => ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(new Date().toLocaleDateString('en', { weekday: 'short', timeZone: 'Europe/Zurich' })));
      // The test site's last four Mondays had 14, 10, 10 and 10 reports, the Tuesdays 24, 20, 20
      // and 20, and so on. The days before today were this week, the others last week.
      const text = (i) => (i < today ? new RegExp(`^${names[i]} \\d\\d\\.\\d\\d\\.${10 * (i + 1) + 4} · average ${10 * (i + 1) + 1}$`) : new RegExp(`^${names[i]}average ${10 * (i + 1) + 1} · last week ${10 * (i + 1) + 4}$`));
      const readout = (id = 'weekdays') => s.page.textContent(`#${id} .readout`);
      const idle = await readout();
      assert.match(idle, today ? /^latest / : /^today, Monday/);
      // Four bars a weekday, this week's last and the 3 before it in grey; the days that aren't over
      // have none for this week.
      const bars = (id) => s.page.$$eval(`#${id} .bar`, (els) => els.map((el) => [el.classList.contains('old') ? 'old' : 'this', Number(el.getAttribute('x')), Number(el.getAttribute('height'))]));
      const all = await bars('weekdays');
      assert.deepEqual(all.map(([kind]) => kind), names.flatMap((_, i) => ['old', 'old', 'old', ...(i < today ? ['this'] : [])]));
      assert.ok(all.every(([, x], i) => !i || x > all[i - 1][1]), 'the bars are not from left to right');
      const unit = all[0][2] / 10; // a Monday 3 weeks ago had 10 reports
      const values = names.flatMap((_, i) => { const n = 10 * (i + 1); return i < today ? [n, n, n, n + 4] : [n, n, n + 4]; });
      all.forEach(([, , height], i) => assert.ok(Math.abs(height / unit - values[i]) < 1, `bar ${i} is ${height / unit} high, not ${values[i]}`));
      assert.equal(await s.page.locator('#weekdays .average').count(), 7);
      assert.deepEqual(await s.page.$$eval('#weekdays .value', (els) => els.map((el) => el.textContent)), names.slice(0, today).map((_, i) => String(10 * (i + 1) + 4)));
      await s.page.focus('#weekdays .plot');
      for (let i = 0; i < 7; i++) {
        await s.page.keyboard.press('ArrowRight');
        assert.match(await readout(), text(i));
      }
      const days = () => s.page.$$eval('#weekdays .legend .legend-num', (els) => els.map((el) => el.textContent));
      assert.deepEqual(await days(), ['70', '70', '70', '74']);
      await s.page.evaluate(() => document.activeElement.blur());
      assert.equal(await readout(), idle);
      const plot = await s.page.locator('#weekdays .plot').boundingBox();
      await s.page.locator('#weekdays .plot').hover({ position: { x: 60, y: plot.height / 2 } });
      assert.match(await readout(), text(0));
      assert.deepEqual(await days(), ['10', '10', '10', '14']);
      await s.page.locator('#h-weekdays').hover();
      assert.equal(await readout(), idle);
      // The overview has the same, and the days one by one, today's in grey.
      await s.page.click('.tabs a[href="#overview"]');
      await s.page.waitForSelector('#days30 .plot svg');
      assert.equal(await readout('this-week'), idle);
      assert.deepEqual((await bars('this-week')).map(([kind]) => kind), (await bars('weekdays')).map(([kind]) => kind));
      assert.match(await readout('days30'), /, so far1$/);
      assert.equal(await s.page.locator('#days30 .bar').count(), 30);
      assert.equal(await s.page.locator('#days30 .bar.old').count(), 1);
      await s.page.focus('#days30 .plot');
      await s.page.keyboard.press('ArrowLeft');
      await s.page.keyboard.press('ArrowLeft');
      assert.match(await readout('days30'), new RegExp(`^${names[(today + 6) % 7].slice(0, 3)} \\d\\d\\.\\d\\d\\.${10 * (((today + 6) % 7) + 1) + 4}$`));
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test("the overview's charts and numbers lead to their bigger versions, over the same time", async () => {
    for (const device of [DESKTOP, PHONE]) {
      const s = await launch(t, device);
      const press = (selector) => (device === PHONE ? s.page.tap(selector) : s.page.click(selector));
      const arrived = async (target, part, range) => {
        await s.page.waitForFunction((id) => location.hash === `#${id}` && document.getElementById(id).checkVisibility(), target);
        assert.deepEqual(await shown(s.page), [part]);
        await s.page.waitForFunction((id) => {
          const { top } = document.getElementById(id).getBoundingClientRect();
          return top >= document.querySelector('.topbar').getBoundingClientRect().bottom && top < innerHeight;
        }, target);
        if (range) {
          const button = `[data-timeline="${part === 'server' ? 'minutes' : 'usage'}"] button[data-span="${range}"]`;
          await s.page.waitForFunction((b) => document.querySelector(b).getAttribute('aria-pressed') === 'true', button);
        }
        await s.page.goBack();
        await s.page.waitForFunction(() => document.getElementById('overview').checkVisibility());
      };
      try {
        await go(s.page, t.site.url);
        for (const [chart, ...to] of [['days30', 'h-traffic', 'visitors', 4320], ['this-week', 'h-weekdays', 'visitors'], ['requests24', 'h-load', 'server', 1440]]) {
          const idle = await s.page.textContent(`#${chart} .readout`);
          await press(`#${chart} .plot`);
          await arrived(...to);
          if (device === PHONE) assert.equal(await s.page.textContent(`#${chart} .readout`), idle, 'the bar tapped stays marked');
          await s.page.focus(`#${chart} .plot`);
          await s.page.keyboard.press('Enter');
          await arrived(...to);
          await press(`.panel:has(#${chart}) .more`);
          await arrived(...to);
        }
        // Whatever the bigger charts showed before, they show the small one's time.
        await s.page.click('.tabs a[href="#server"]');
        await s.page.click(`${load} button[data-span="60"]`);
        await s.page.click('.tabs a[href="#overview"]');
        const tiles = [['browsers', 'h-traffic', 'visitors'], ['weekday', 'h-weekdays', 'visitors'], ['requests', 'h-load', 'server', 1440], ['errors', 'c-errors', 'server', 1440],
          ['page', 'c-page', 'server', 1440], ['memory', 'c-memory', 'server', 1440], ['refreshes', 'h-refresh', 'menus']];
        assert.deepEqual(await s.page.$$eval('.tile [data-spark]', (els) => els.map((el) => el.dataset.spark)), tiles.map(([spark]) => spark));
        for (const [spark, ...to] of tiles) {
          await press(`.tile:has([data-spark="${spark}"])`);
          await arrived(...to);
        }
        // The tile of the browsers shows 14 days, so does the bigger chart.
        await press('.tile:has([data-spark="browsers"])');
        await s.page.waitForFunction(() => {
          const [from, to] = document.querySelector('[data-timeline="usage"] .tl-info').textContent.match(/\d\d\.\d\d\./g)
            .map((d) => Date.UTC(2024, Number(d.slice(3, 5)) - 1, Number(d.slice(0, 2))) / 86400000);
          return [13, 14].includes((to - from + 366) % 366);
        });
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('a number clicked before the charts are loaded shows its time once they are', async () => {
    const s = await launch(t, DESKTOP);
    try {
      let answer;
      const wait = new Promise((resolve) => { answer = resolve; });
      await s.page.route('**/admin/data.json', async (route) => { await wait; await route.continue(); });
      await s.page.goto(`${t.site.url}/admin`);
      await s.page.click('#h-days30 .more');
      await s.page.waitForFunction(() => document.getElementById('visitors').checkVisibility());
      answer();
      await s.page.waitForSelector('[data-timeline="usage"] button[data-span="4320"][aria-pressed="true"]');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('warnings of the same kind share a line, which opens to show each', async () => {
    const s = await launch(t, DESKTOP);
    try {
      await go(s.page, t.site.url, '#server');
      const lines = s.page.locator('#live-logs tbody tr');
      assert.equal(await lines.count(), 2);
      // The test site logs one for each canteen on FOOD2050 and each of three weeks.
      const canteens = food2050Canteens.length;
      const line = await lines.nth(0).textContent();
      assert.ok(line.includes(`FOOD2050 refresh failed, keeping previous menus ${canteens * 3}× ${canteens} canteens, 3 weeks: server misbehaving`), line);
      assert.equal(await s.page.locator('.log-group li').first().isVisible(), false);
      await lines.nth(0).locator('summary').click();
      assert.equal(await s.page.locator('.log-group li').count(), canteens * 3);
      assert.equal(await s.page.locator('.log-group li').first().isVisible(), true);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  const HUGE = { viewport: { width: 2547, height: 1172 } };
  const TABLET = { viewport: { width: 820, height: 1180 } };
  const SMALL = { viewport: { width: 320, height: 568 } };
  for (const [name, device] of [['a huge screen', HUGE], ['a wide screen', DESKTOP], ['a tablet', TABLET], ['a phone', PHONE], ['a small phone', SMALL]]) {
    test(`long texts don't make the page wider, and can be read in full, on ${name}`, async () => {
      const s = await launch(t, device);
      try {
        await go(s.page, t.site.url);
        const main = () => s.page.$eval('main', (el) => el.getBoundingClientRect().width);
        const width = await main();
        if (device === HUGE) assert.equal(width, 1640 + 2 * await s.page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('main')).paddingLeft)));
        // The top bar and the footer take the whole window.
        assert.deepEqual(await s.page.$$eval('.site-header, .page-meta', (els) => els.map((el) => el.getBoundingClientRect().width)), [device.viewport.width, device.viewport.width]);
        // Here also a long line of words, like the list of failing canteens when all of them fail.
        await s.page.$eval('#live-status .notice-line', (el) => { el.append(' Mensa'.repeat(800)); });
        for (const part of PARTS) {
          await s.page.click(`.tabs a[href="#${part}"]`);
          await s.page.waitForFunction((id) => document.getElementById(id).checkVisibility(), part);
          // With all that can be opened open.
          await s.page.$$eval('details', (all) => all.forEach((d) => { d.open = true; }));
          assert.equal(await wider(s.page), 0, `${part} is wider than the screen`);
          assert.equal(await main(), width, `${part} has another width`);
          // Nothing sticks out of its panel, but for tables that scroll, on narrow screens.
          const out = await s.page.$$eval('.part.shown .panel, .part.shown .tile', (panels) => panels.flatMap((panel) => {
            const edge = panel.getBoundingClientRect().right + 0.5;
            return [...panel.querySelectorAll('*')].filter((el) => el.checkVisibility() && !el.closest('.scroll, svg, .cells, .sr-only') && el.getBoundingClientRect().right > edge).map((el) => `${el.tagName}.${el.className}`);
          }));
          assert.deepEqual(out, [], part);
          if (part === 'server') assert.equal(await s.page.$eval('#live-logs .scroll', (el) => el.scrollWidth - el.clientWidth), 0, 'the warnings are cut off');
          if (device === HUGE || device === DESKTOP) {
            const tables = await s.page.$$eval('.part.shown .scroll', (all) => all.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.querySelector('caption').textContent));
            assert.deepEqual(tables, [], 'tables wider than their panel');
          }
        }
        // The long error of the refresh before the latest.
        await s.page.click('.tabs a[href="#menus"]');
        await s.page.click('.refresh-steps [data-step="-1"]');
        assert.match(await s.page.textContent('#refresh-detail .run-parts'), /failed: eth: english menus: .* \(the end\)/);
        assert.equal(await wider(s.page), 0);
      } finally {
        await s.close();
      }
    });
  }

  test('the buttons fetch a failed canteen again, and the result shows everywhere', async () => {
    const s = await launch(t, DESKTOP);
    try {
      await go(s.page, t.site.url, '#menus');
      const status = () => s.page.textContent('.manage-status');
      const finished = (text) => s.page.waitForFunction((want) => document.querySelector('.manage-status').textContent === want, text);
      const failed = s.page.locator('#menus button[data-target="failed"]');
      const row = s.page.locator('#menus .target[data-failed]');
      assert.equal(await row.count(), 1);
      assert.equal(await row.locator('.target-name').textContent(), failing);
      assert.equal(await row.locator('.result').textContent(), 'failed: 503 Service Unavailable');
      assert.equal(await s.page.locator('.tabs a[href="#menus"] .dot.critical').count(), 1);
      assert.equal(await failed.textContent(), 'Fetch all failed (1)');
      assert.ok((await s.page.textContent('#live-status')).includes(`Failing ${failing}`));

      await row.locator('button').click();
      await s.page.waitForFunction(() => [...document.querySelectorAll('#menus button[data-do="refresh"]')].every((b) => b.disabled));
      await finished(`${failing}: ok`);
      assert.equal(await row.count(), 0);
      assert.equal(await failed.isDisabled(), true, 'nothing is left to fetch again');
      assert.equal(await s.page.locator('#menus .target button:disabled').count(), 0);
      assert.ok(!(await s.page.textContent('#live-status')).includes(`Failing ${failing}`));
      assert.equal(await s.page.locator('#live-status a[href="#h-fetch"]').count(), 0); // its mark stays: a page is empty
      // The history has it as a refresh of its own, of only that canteen, and shows it.
      const detail = await s.page.textContent('#refresh-detail');
      const own = menuPages.filter(({ canteen }) => canteen === failing).length;
      assert.match(detail, /latest, took \d+ s, started here/);
      assert.ok(detail.includes(`${own} ${own === 1 ? 'part' : 'parts'} ok ${2 + menuPages.length - own} not in this refresh`), detail);
      const last = `[data-row="${await s.page.locator('.target', { hasText: failing }).first().getAttribute('data-row')}"] .cell`;
      assert.equal(await s.page.locator(last).last().evaluate((c) => c.classList.contains('good')), true);

      // ETH's button reads the portions' weights too, and its row says how that went.
      await s.page.click('#menus button[data-target="eth"]');
      await finished('ETH (all canteens, portion weights): ok, portion weights for 230 of 242 dishes');

      await s.page.click('#menus button[data-target="all"]');
      await finished('Done: nothing is failing');
      // With a refresh running already, the page says so once loaded, and offers the buttons after.
      await s.page.evaluate(() => fetch('/admin/refresh', { method: 'POST', body: new URLSearchParams({ target: 'all' }) }));
      await s.page.reload();
      await finished('A refresh is running…');
      await finished('');
      assert.equal(await s.page.locator('#menus .target button:disabled').count(), 0);
      assert.equal(await status(), '');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  // After the tests that count on the refreshes the site began with: this adds one, as does the
  // one before.
  test('the page updates itself, and keeps what is open; its clock runs', async () => {
    const s = await launch(t, { ...DESKTOP, reducedMotion: 'reduce' }); // nothing glides: positions can be compared
    try {
      await s.page.clock.install();
      await go(s.page, t.site.url, '#menus');
      const time = () => s.page.textContent('#clock');
      const before = await time();
      assert.match(before, /^\d\d:\d\d:\d\d$/);
      await s.page.waitForFunction((b) => document.getElementById('clock').textContent !== b, before);

      // Things opened in three of the parts, and one with the focus.
      const chosen = () => s.page.locator('#refresh-days .cell[aria-pressed="true"]').getAttribute('data-at');
      await s.page.locator('#refresh-days .run-day').nth(1).locator('.cell').first().click();
      const refresh = await chosen();
      const count = await s.page.locator('#refresh-days .cell').count();
      await s.page.click('.tabs a[href="#server"]');
      await s.page.locator('#live-logs summary').first().click();
      await s.page.click('.tabs a[href="#features"]');
      await s.page.click('#features button[data-span="14"]');
      await s.page.focus('[data-field="diet"] .plot');
      await s.page.evaluate(() => scrollTo(0, 300));
      const y = await s.page.evaluate(() => scrollY);
      // A refresh runs on the server, unasked by this page.
      await s.page.evaluate(() => fetch('/admin/refresh', { method: 'POST', body: new URLSearchParams({ target: 'eth' }) }));
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await s.page.$eval('#live-stored .stored', (el) => { el.dataset.same = ''; });
      await s.page.clock.fastForward(60000);
      await s.page.waitForFunction((n) => document.querySelectorAll('#refresh-days .cell').length === n + 1, count);
      assert.equal(await chosen(), refresh, 'another refresh is shown');
      assert.equal(await s.page.locator('.log-group').first().getAttribute('open'), '', 'the open warnings closed');
      assert.equal(await s.page.locator('#features button[aria-pressed="true"]').getAttribute('data-span'), '14');
      assert.equal(await s.page.evaluate(() => document.activeElement.closest('[data-field]')?.dataset.field), 'diet');
      assert.equal(await s.page.locator('#live-stored [data-same]').count(), 1, 'a part that did not change was replaced');
      assert.deepEqual(await shown(s.page), ['features']);
      assert.equal(await s.page.evaluate(() => scrollY), y);
      // The tiles keep their charts when they are replaced.
      await s.page.click('.tabs a[href="#overview"]');
      assert.equal(await s.page.$$eval('.spark', (all) => all.filter((el) => !el.firstChild).length), 0, 'a tile lost its chart');

      // Without an answer the page says so, in every part, until there is one again.
      const note = (text) => s.page.waitForFunction((want) => document.querySelector('.live-note').textContent.startsWith(want) && (want || !document.querySelector('.live-note').textContent), text);
      await s.page.context().route('**/admin*', (route) => route.abort());
      await s.page.clock.fastForward(60000);
      await note('Not updated since ');
      for (const part of PARTS) {
        await s.page.click(`.tabs a[href="#${part}"]`);
        assert.equal(await s.page.locator('.live-note').isVisible(), true, part);
      }
      await s.page.context().unroute('**/admin*');
      await s.page.clock.fastForward(60000);
      await note('');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('acknowledging warnings, errors and empty pages, where "Show" leads, dims them and takes the marks off', async () => {
    const s = await launch(t, PHONE);
    try {
      await go(s.page, t.site.url);
      const tile = s.page.locator('#live-status .tile', { hasText: 'Server errors' });
      assert.equal(await tile.locator('.dot.critical').count(), 1);
      assert.equal(await s.page.locator('#live-logs tr.acked').count(), 0);
      const box = s.page.locator('#live-status .attention');
      assert.match(await box.textContent(), /Empty for 3 refreshes in a row, check their URLs: uzh-seerose\/dinner\s+Not acknowledged\s+server errors, \d+ in the list/);
      assert.equal(await box.getByRole('button', { name: 'Acknowledge' }).count(), 1);
      assert.equal(await s.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'wider than the screen');
      await box.getByRole('link', { name: 'Show' }).click();
      const there = s.page.locator('#live-logs').getByRole('button', { name: 'Acknowledge' });
      await there.click(); // waits until that part shows
      assert.deepEqual(await shown(s.page), ['server']);
      await there.waitFor({ state: 'detached' });
      assert.equal(await s.page.textContent('.attention-title'), 'All fine');
      assert.match(await box.textContent(), /Still empty, acknowledged: uzh-seerose\/dinner/);
      assert.equal(await s.page.locator('.tabs .dot').count(), 0);
      assert.equal(await tile.locator('.dot.good').count(), 1);
      assert.match(await tile.textContent(), /acknowledged/);
      assert.equal(await s.page.locator('#live-logs tbody tr:not(.acked)').count(), 0);
      // Still so after loading the page again.
      await s.page.reload();
      assert.equal(await s.page.locator('.ack').count(), 0);
      assert.equal(await s.page.textContent('.attention-title'), 'All fine');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  // After the tests that count on the warnings the site began with: this adds some.
  test('the warnings and errors show 10 lines, and 10 more with each click, also after an update', async () => {
    const warn = (text) => fetch(`${t.site.url}/__test/warn?text=${encodeURIComponent(text)}`, { method: 'POST' });
    for (let i = 1; i <= 21; i++) await warn(`warning ${i}`); // 23 lines with the two there were
    for (const device of [DESKTOP, PHONE]) {
      const s = await launch(t, device);
      try {
        await s.page.clock.install();
        await go(s.page, t.site.url, '#server');
        const lines = s.page.locator('#live-logs tbody tr');
        const more = s.page.locator('#live-logs').getByRole('button', { name: 'Show more' });
        const count = (n) => s.page.waitForFunction((want) => document.querySelectorAll('#live-logs tbody tr').length === want, n);
        const total = device === DESKTOP ? 23 : 24;
        assert.equal(await lines.count(), 10);
        assert.match(await lines.first().textContent(), device === DESKTOP ? /warning 21$/ : /one more$/);
        assert.equal(await s.page.textContent('.more-logs .muted'), `10 of ${total} lines`);

        // The new lines come below those there were, which stay where they are on the screen.
        const tenth = () => lines.nth(9).evaluate((el) => Math.round(el.getBoundingClientRect().top));
        await more.focus();
        const y = await tenth();
        await s.page.keyboard.press('Enter');
        await count(20);
        assert.equal(await s.page.textContent('.more-logs .muted'), `20 of ${total} lines`);
        assert.ok(Math.abs(await tenth() - y) <= 1, `the lines moved from ${y} to ${await tenth()}`);
        assert.equal(await s.page.evaluate(() => document.activeElement.textContent), 'Show more');
        assert.match(await lines.nth(10).textContent(), device === DESKTOP ? /warning 11$/ : /warning 12$/);

        // An update keeps as many, with what is new on top.
        if (device === DESKTOP) {
          await warn('one more');
          await s.page.clock.fastForward(60000);
          await s.page.waitForFunction(() => document.querySelector('#live-logs tbody tr').textContent.includes('one more'));
          assert.equal(await lines.count(), 20);
        }
        // Without an answer it says so, and can be clicked again.
        await s.page.context().route('**/admin?logs=*', (route) => route.abort());
        await more.click();
        await s.page.waitForFunction(() => document.querySelector('.live-note').textContent.startsWith('No more warnings loaded'));
        assert.equal(await lines.count(), 20);
        await s.page.context().unroute('**/admin?logs=*');

        await more.click();
        await count(24);
        assert.equal(await s.page.textContent('.live-note'), '');
        assert.equal(await more.count(), 0);
        assert.equal(await s.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'wider than the screen');
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('an allergen name that the site does not know can be decided on, and the dishes follow', async () => {
    for (const device of [DESKTOP, PHONE]) {
      const on = device === PHONE ? ' (phone)' : '';
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich' }).format(new Date());
      const s = await launch(t, device);
      try {
        const { page } = s;
        await go(page, t.site.url);
        assert.equal(await page.locator('#live-status a[href="#h-allergens"]').count(), 0);
        await t.site.allergen(today, `Hühnerei${on}`);
        await t.site.allergen(today, `Zimt${on}`); // what the dish has now
        // The page is told by itself: here at once, like after a minute.
        await page.evaluate(() => update());
        await page.click('#live-status a[href="#h-allergens"]');
        await page.waitForFunction(() => document.getElementById('live-allergens').checkVisibility());
        assert.match(await page.textContent('#live-status .attention'), /2 unknown allergen names on the menus: decide/);
        assert.equal(await wider(page), 0, 'wider than the screen');
        const form = (name) => page.locator(`#live-allergens form[data-name="${name}${on}"]`);
        assert.match(await form('Zimt').textContent(), /ETH, .+: .+ lunch 1, day 1/);
        // The names of a new allergen are only asked for one.
        assert.equal(await form('Zimt').locator('[name="en"]').isVisible(), false);
        await form('Zimt').locator('select').selectOption({ label: 'A new allergen' });
        await form('Zimt').locator('[name="en"]').fill('Cinnamon');

        // Saving another one meanwhile leaves that as it is.
        await form('Hühnerei').locator('select').selectOption({ label: 'Eggs' });
        await form('Hühnerei').getByRole('button').click();
        await page.waitForFunction((name) => document.querySelector('.allergens-status').textContent === `Saved: ${name}`, `Hühnerei${on}`);
        await page.waitForFunction((name) => document.querySelector(`#live-allergens form[data-name="${name}"] .status.open`), `Hühnerei${on}`);
        assert.equal(await form('Hühnerei').locator('select option:checked').textContent(), 'Eggs');
        assert.equal(await form('Zimt').locator('[name="en"]').inputValue(), 'Cinnamon');
        assert.equal(await form('Zimt').locator('.status.closed').count(), 1, 'not saved yet');

        // Without a German name, it isn't saved.
        await form('Zimt').locator('[name="de"]').fill('');
        await form('Zimt').getByRole('button').click();
        await page.waitForFunction(() => /^Not saved: a new allergen needs a name/.test(document.querySelector('.allergens-status').textContent));
        await form('Zimt').locator('[name="de"]').fill('Zimt');
        await form('Zimt').getByRole('button').click();
        await page.waitForFunction(() => !document.querySelector('#live-allergens .status.closed'));
        await page.click('.tabs a[href="#overview"]');
        assert.equal(await page.locator('#live-status a[href="#h-allergens"]').count(), 0);

        // The site shows it, and can filter it out.
        const site = await s.context.newPage();
        await site.goto(`${t.site.url}/?meal=lunch`);
        const dish = site.locator('.dish[data-allergens*="new-"]');
        assert.equal(await dish.count(), 1);
        assert.match(await dish.locator('template.detail').evaluate((d) => d.content.textContent), /Gluten, Cinnamon/);
        assert.ok(await site.locator('[data-page="hide"] .choice', { hasText: 'Cinnamon' }).count() >= 1);

        // Taken back, it is to be decided on again; then left out.
        await page.click('.tabs a[href="#menus"]');
        for (const [label, state] of [['Not decided yet', 'closed'], ['Not an allergen: leave it out', 'open']]) {
          await form('Zimt').locator('select').selectOption({ label });
          await form('Zimt').getByRole('button').click();
          await page.waitForFunction(([name, state]) => document.querySelector(`#live-allergens form[data-name="${name}"] .status.${state}`), [`Zimt${on}`, state]);
        }
        await site.reload();
        assert.equal(await dish.count(), 0);
        assert.equal(await site.locator('template.detail').evaluateAll((all) => all.filter((d) => d.content.querySelector('.more-allergens')).length), 0);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('a backup can be made, checked and restored', async () => {
    for (const device of [DESKTOP, PHONE]) {
      const s = await launch(t, device);
      try {
        const { page } = s;
        await go(page, t.site.url, '#h-backups');
        const last = page.locator('#live-backups .backups-status');
        // One click while it is made starts no second.
        await page.getByRole('button', { name: 'Back up now' }).click();
        await page.waitForFunction(() => /made and checked the backup of .+ All of it can be restored: menus of 5 past days/.test(document.querySelector('.backups-status').textContent));
        assert.equal(await page.locator('#live-backups .status.closed').count(), 0);
        assert.equal(await wider(page), 0, 'wider than the screen');

        // The newest few are listed, the others below; one that can't be used says so.
        assert.equal(await page.locator('#live-backups .backup-do:visible').count(), 5);
        await page.locator('.backups-older summary').click();
        assert.ok(await page.locator('#live-backups .backup-do:visible').count() >= 7);
        await page.locator('#live-backups .backup-do').last().getByRole('button', { name: /^Check/ }).click();
        await page.waitForFunction(() => /can't be used: not a backup/.test(document.querySelector('.backups-status').textContent));
        assert.equal(await page.locator('.backups-older').evaluate((d) => d.open), true, 'the older ones closed');
        await page.waitForFunction(() => !document.querySelector('#live-backups button:disabled'));

        // Restoring asks first, and only sliding all the way says yes; then the page waits for the
        // server and loads again.
        const newest = page.locator('#live-backups .backup-do').first().getByRole('button', { name: /^Restore/ });
        const question = page.locator('#slide-question');
        const slide = question.locator('.slide');
        const started = () => page.evaluate(async () => (await (await fetch('/admin/manage.json')).json()).backup !== undefined);
        await newest.click();
        assert.match(await question.textContent(), /Restore this backup\?[^]+\d{2}\.\d{2}\.\d{4}/);
        assert.equal(await wider(page), 0, 'wider than the screen');
        for (const [from, to] of [[1, 1], [0.5, 0.5], [0.5, 1], [0, 0], [0, 0.9]]) {
          await drag(slide, from, to);
          assert.deepEqual([await question.isVisible(), await slide.locator('input').inputValue(), await started()], [true, '0', false], `from ${from} to ${to}`);
        }
        await page.keyboard.press('Enter');
        assert.deepEqual([await question.isVisible(), await started()], [true, false], 'Enter says yes');
        await question.getByRole('button', { name: 'Cancel' }).click();
        assert.deepEqual([await question.isVisible(), await started()], [false, false]);
        assert.equal(await page.locator('#live-backups button:disabled').count(), 0, 'started without a yes');
        await newest.click();
        await page.keyboard.press('Escape');
        assert.deepEqual([await question.isVisible(), await started()], [false, false]);
        await page.evaluate(() => { window.samePage = true; });
        await newest.click();
        if (device === PHONE) await drag(slide, 0, 1);
        else { // by keyboard
          await slide.locator('input').focus();
          await page.keyboard.press('End');
          assert.deepEqual([await question.isVisible(), await started()], [true, false], 'one key says yes');
          for (let n = 0; n < 99; n++) await page.keyboard.press('ArrowRight');
          assert.equal(await started(), false);
          await page.keyboard.press('ArrowRight');
        }
        await page.waitForFunction(() => !window.samePage && /restored, 7 files put back/.test(document.querySelector('.backups-status')?.textContent), null, { timeout: 15000 });
        assert.match(await last.textContent(), /restored/);
        assert.ok(await page.evaluate(() => document.getElementById('live-backups').checkVisibility()), 'another part shows');
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('the server restarts only when the slider says so', async () => {
    for (const device of [DESKTOP, PHONE]) {
      const s = await launch(t, device);
      try {
        const { page } = s;
        await go(page, t.site.url, '#h-restart');
        const started = () => page.evaluate(async () => (await (await fetch('/admin/manage.json')).json()).started);
        const before = await started();
        const posts = [];
        page.on('request', (r) => { if (r.method() === 'POST') posts.push(new URL(r.url()).pathname); });
        const question = page.locator('#slide-question');
        const ask = () => page.getByRole('button', { name: 'Restart', exact: true }).click();
        await ask();
        assert.match(await question.textContent(), /Restart the server\?[^]+Slide to restart/);
        await drag(question.locator('.slide'), 0, 0.8);
        await question.getByRole('button', { name: 'Cancel' }).click();
        assert.deepEqual([posts, await started()], [[], before]);
        await page.evaluate(() => { window.samePage = true; });
        await ask();
        await drag(question.locator('.slide'), 0, 1);
        await page.waitForFunction(() => !window.samePage && document.getElementById('restart')?.checkVisibility(), null, { timeout: 15000 });
        assert.deepEqual(posts.filter((path) => path !== '/api/stats'), ['/admin/restart']);
        assert.notEqual(await started(), before);
        assert.deepEqual(s.errors, []);
      } finally {
        await s.close();
      }
    }
  });

  test('the admin page follows the theme set on the site', async () => {
    const s = await launch(t, DESKTOP);
    try {
      await s.page.addInitScript(() => localStorage.setItem('mp', JSON.stringify({ v: 2, theme: 'dark' })));
      await s.page.goto(`${t.site.url}/admin`);
      assert.equal(await s.page.getAttribute('html', 'data-theme'), 'dark');
      assert.equal(await s.page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(0, 0, 0)');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
