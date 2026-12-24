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
const PARTS = ['overview', 'visitors', 'menus', 'server'];
// go opens a part or section of the page, once the charts are drawn.
const go = async (page, url, hash = '') => {
  await page.goto(`${url}/admin${hash}`);
  await page.waitForFunction(() => document.querySelector('#refresh-days .cell'));
};
const shown = (page) => page.$$eval('.part', (parts) => parts.filter((p) => p.checkVisibility()).map((p) => p.id));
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
        await s.page.waitForFunction(() => document.getElementById('menus').checkVisibility());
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
      await s.page.waitForSelector('[data-chart="feature"] .plot svg');
      await drawn(['[data-chart="browsers"]', '[data-chart="usageRequests"]', '[data-chart="firstOpen"]', '[data-chart="feature"]', '#weekdays']);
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

  test('a feature shows its share, and its values per day in the chart', async () => {
    const s = await launch(t, DESKTOP);
    try {
      await go(s.page, t.site.url, '#visitors');
      await s.page.waitForSelector('[data-chart="feature"] .plot svg');
      const title = () => s.page.textContent('[data-chart="feature"] .chart-title');
      const feature = (field) => s.page.locator(`.feature[data-field="${field}"]`);
      const pressedFeatures = () => s.page.$$eval('.feature[aria-pressed="true"]', (all) => all.map((b) => b.dataset.field));
      assert.deepEqual(await pressedFeatures(), ['app']);
      assert.equal(await title(), 'Opened from the home screen');
      // Yesterday's reports of the test site say nothing but their number.
      assert.equal(await feature('app').locator('.feature-share').textContent(), '0%');
      await feature('lang').click();
      assert.equal(await title(), 'Language');
      assert.deepEqual(await pressedFeatures(), ['lang']);
      // The test site's one report today was in English: all of today's bar.
      await s.page.waitForFunction(() => document.querySelector('[data-chart="feature"] .readout').textContent.endsWith('1 report'));
      const legend = () => s.page.$$eval('[data-chart="feature"] .legend li', (items) => items.map((li) => li.textContent).join(' | '));
      await s.page.waitForFunction(() => document.querySelector('[data-chart="feature"] .legend li')?.textContent.startsWith('en'));
      assert.equal(await legend(), 'en100% · 1 | de0% · 0');
      await feature('stars').focus();
      await s.page.keyboard.press('Enter');
      assert.equal(await title(), 'Starred dishes');
      await s.page.waitForFunction(() => document.querySelectorAll('[data-chart="feature"] .legend li').length === 6);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('on a phone, a feature far down brings its chart into view', async () => {
    const s = await launch(t, PHONE);
    try {
      await go(s.page, t.site.url, '#visitors');
      await s.page.locator('.feature[data-field="errors"]').scrollIntoViewIfNeeded();
      await s.page.locator('.feature[data-field="errors"]').tap();
      await s.page.waitForFunction(() => {
        const chart = document.querySelector('.shares-chart').getBoundingClientRect();
        return chart.top >= document.querySelector('.topbar').getBoundingClientRect().bottom && chart.top < innerHeight / 2;
      });
      assert.equal(await s.page.textContent('[data-chart="feature"] .chart-title'), 'Script errors');
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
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

      // A source's row says how it did, and leads to the refresh.
      const row = s.page.locator('.target[data-failed]');
      assert.match(await row.locator('.recent').textContent(), /^· 1× failed in 7 days$/);
      await row.locator('.cell.critical').last().click();
      await s.page.waitForFunction(() => location.hash === '#h-refresh');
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
      assert.equal(await s.page.locator('#weekdays .bar').count(), today);
      assert.equal(await s.page.locator('#weekdays .average').count(), 7);
      assert.deepEqual(await s.page.$$eval('#weekdays .value', (els) => els.map((el) => el.textContent)), names.slice(0, today).map((_, i) => String(10 * (i + 1) + 4)));
      await s.page.focus('#weekdays .plot');
      for (let i = 0; i < 7; i++) {
        await s.page.keyboard.press('ArrowRight');
        assert.match(await readout(), text(i));
      }
      const days = () => s.page.$$eval('#weekdays .legend .legend-num', (els) => els.map((el) => el.textContent));
      assert.deepEqual(await days(), ['74', '70', '70', '70']);
      await s.page.evaluate(() => document.activeElement.blur());
      assert.equal(await readout(), idle);
      const plot = await s.page.locator('#weekdays .plot').boundingBox();
      await s.page.locator('#weekdays .plot').hover({ position: { x: 60, y: plot.height / 2 } });
      assert.match(await readout(), text(0));
      assert.deepEqual(await days(), ['14', '10', '10', '10']);
      await s.page.locator('#h-weekdays').hover();
      assert.equal(await readout(), idle);
      // The overview has the same, and the days one by one, today's in grey.
      await s.page.click('.tabs a[href="#overview"]');
      await s.page.waitForSelector('#days30 .plot svg');
      assert.equal(await readout('this-week'), idle);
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
      await s.page.click('.tabs a[href="#visitors"]');
      await s.page.click('.feature[data-field="lang"]');
      await s.page.focus('.feature[data-field="lang"]');
      const y = await s.page.evaluate(() => scrollY); // its chart was scrolled into view at once
      // A refresh runs on the server, unasked by this page.
      await s.page.evaluate(() => fetch('/admin/refresh', { method: 'POST', body: new URLSearchParams({ target: 'eth' }) }));
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await s.page.$eval('#live-shares .features-note', (el) => { el.dataset.same = ''; });
      await s.page.clock.fastForward(60000);
      await s.page.waitForFunction((n) => document.querySelectorAll('#refresh-days .cell').length === n + 1, count);
      assert.equal(await chosen(), refresh, 'another refresh is shown');
      assert.equal(await s.page.locator('.log-group').first().getAttribute('open'), '', 'the open warnings closed');
      assert.equal(await s.page.locator('.feature[aria-pressed="true"]').getAttribute('data-field'), 'lang');
      assert.equal(await s.page.evaluate(() => document.activeElement.dataset.field), 'lang');
      assert.equal(await s.page.locator('#live-shares [data-same]').count(), 1, 'a part that did not change was replaced');
      assert.deepEqual(await shown(s.page), ['visitors']);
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
