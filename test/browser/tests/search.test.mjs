// What a search understands (words.js, search.js): words that mean the same, typing errors, wishes for
// nutrition values and prices. And what it must never guess: that a dish is without something.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PHONE, inEachBrowser, launch, zurichAt } from './helpers.mjs';

// What the first canteen serves for lunch on every day, the others nothing: name, German name,
// description, diet, price, and the portion's calories and protein if they are known.
const DISHES = [
  ['Pizza Margherita', '', 'Mozzarella, Basil', 'vegetarian', 9, 900, 30],
  ['Penne', '', 'Tomatensauce, Reibkäse', 'vegetarian', 7, 700, 20],
  ['Turkey steak', 'Trutensteak', 'Sushi Rice, Broccoli', 'meat', 12, 450, 45],
  ['Poulet Curry', '', 'Basmatireis', 'meat', 10, 650, 40],
  ['Lentil salad', 'Linsensalat', 'With walnuts', 'vegan', 6, 400, 22],
  ['Preiselbeer Dessert', '', 'Reichhaltig', 'vegetarian', 4, 500, 5],
  ['Lasagne', '', 'Rindshackfleisch', 'meat', 11, 1000, 42],
  ['Protein Buffet', '', 'By weight', '', 3],
  ['Small soup', 'Kleine Suppe', 'Kürbis', 'vegan', 2, 90, 2],
];
const PIZZA = 'Pizza Margherita';
const both = (en, de) => (de ? `<span lang="en">${en}</span><span lang="de">${de}</span>` : en);
const dishHTML = ([name, nameDe, description, diet, price, kcal, protein], i) => `<li class="dish" data-order="${i}" data-diet="${diet}" data-allergens="${name === 'Lentil salad' ? 'nuts' : 'gluten'}" data-name="${name}" data-name-de="${nameDe}"
  data-student="${price.toFixed(2)}" data-staff="${price.toFixed(2)}" data-external="${price.toFixed(2)}"${kcal ? ` data-portion-g="400" data-portion="${kcal} ${kcal / 20} 5 60 10 ${protein / 5} ${protein} 1"` : ' data-by-weight="true"'}>
  <details><summary class="dish-row"><span class="dish-name"><span class="name-text">${both(name, nameDe)}</span></span><span class="price"><span class="price-value"></span></span><span class="dish-desc">${description}</span></summary></details></li>`;
function withDishes(html) {
  let first = true;
  return html.replace(/(<ul class="dishes" data-meal="(\w+)">)[\s\S]*?<\/ul>/g, (_, list, meal) => {
    const dishes = first && meal === 'lunch' ? DISHES.map(dishHTML).join('\n') : '';
    if (dishes) first = false;
    return `${list}${dishes}</ul>`;
  });
}

inEachBrowser((t) => {
  const openWith = async (settings = {}) => {
    const s = await launch(t, { ...PHONE, serviceWorkers: 'block', locale: 'en-GB' });
    const { page } = s;
    await s.context.clock.setFixedTime(zurichAt('10:00'));
    await s.context.addInitScript((x) => {
      if (localStorage.getItem('mp') !== null) return;
      localStorage.setItem('mp-tips', JSON.stringify({ days: 0, last: '', done: ['welcome', 'fav', 'install'], shown: '', which: '' }));
      localStorage.setItem('mp', JSON.stringify({ v: 3, search: true, ...x }));
    }, settings);
    await page.route((url) => url.pathname === '/', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: withDishes(await response.text()) });
    });
    await page.goto(`${t.site.url}/`);
    await page.waitForFunction(() => !document.documentElement.classList.contains('loading'));
    return s;
  };
  // The dishes a search finds, in their order.
  const found = async (page, search) => {
    await page.fill('#search', search);
    return page.$$eval('.dishes[data-meal="lunch"] > .dish', (dishes) => dishes.filter((d) => !d.hidden).map((d) => d.dataset.name));
  };
  const text = (page, selector) => page.$eval(selector, (el) => (el.hidden ? '' : [...el.querySelectorAll('[lang="en"]')].filter((x) => x.checkVisibility()).map((x) => x.textContent).join(' ')));
  const checkAll = async (page, searches) => {
    for (const [search, ...names] of searches) assert.deepEqual(await found(page, search), names, search);
  };

  test('a search finds what means the same, in both languages, and what is meant despite a typing error', async () => {
    const s = await openWith();
    try {
      const { page } = s;
      await checkAll(page, [
        ['chicken', 'Poulet Curry'],
        ['noodles', 'Penne', 'Lasagne'],
        ['nudeln', 'Penne', 'Lasagne'],
        ['penne', 'Penne'], // itself, no other pasta
        ['tomato', 'Penne', PIZZA, 'Lasagne'], // what says so first, then what usually has it
        ['rice', 'Turkey steak', 'Poulet Curry'], // not "Preiselbeer", nor "Reichhaltig"
        ['reis', 'Turkey steak', 'Poulet Curry'],
        ['something with rice', 'Turkey steak', 'Poulet Curry'],
        ['fish or chicken', 'Poulet Curry'],
        ['meat', 'Turkey steak', 'Poulet Curry', 'Lasagne'],
        ['no meat', PIZZA, 'Penne', 'Lentil salad', 'Preiselbeer Dessert', 'Small soup'],
        ...['ohne Fleisch', 'kein Fleisch', 'keine Fleisch', 'kei Fleisch', 'ohni Fleisch', 'without meat'].map((search) => [search, PIZZA, 'Penne', 'Lentil salad', 'Preiselbeer Dessert', 'Small soup']),
        ['vegan', 'Lentil salad', 'Small soup'],
        ['kuerbis', 'Small soup'],
        ['curry basmati', 'Poulet Curry'],
        ['Pizza Margherita', PIZZA],
        ['zzzz'],
      ]);
      assert.equal(await page.isVisible('#search-note'), false, 'nothing to explain');
      for (const [typed, meant, name] of [['lasange', 'lasagne', 'Lasagne'], ['chiken', 'chicken', 'Poulet Curry'], ['pumkin', 'pumpkin', 'Small soup']]) {
        assert.deepEqual(await found(page, typed), [name], typed);
        assert.equal(await text(page, '#search-note'), `Results for “${meant}”`);
      }
      // Emptied, all is as before.
      assert.deepEqual(await found(page, ''), DISHES.map(([name]) => name));
      assert.equal(await page.isVisible('#search-note'), false);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a search for a value goes by the nutrition values and prices, the best first, and shows them', async () => {
    const s = await openWith();
    try {
      const { page } = s;
      await checkAll(page, [
        // Of the seven dishes to compare, the third with the fewest calories; a tiny one last.
        ['light', 'Lentil salad', 'Turkey steak', 'Small soup'],
        ['nöd so schwer', 'Lentil salad', 'Turkey steak', 'Small soup'],
        ['I am hungry', 'Lasagne', PIZZA],
        ['light with a lot of protein', 'Turkey steak', 'Poulet Curry'],
        ['viel Eiweiss', 'Turkey steak', 'Lasagne'],
        ['protein', 'Turkey steak', 'Lasagne', 'Protein Buffet'], // named so, though its values aren't known
        ['protein buffet', 'Protein Buffet'],
        ['under 7 francs', 'Penne', 'Lentil salad', 'Preiselbeer Dessert', 'Small soup'], // not what is sold by weight
        ['unter 450 kcal', 'Turkey steak', 'Lentil salad', 'Small soup'],
        ['more than 30 protein cheaper than 11 chf', PIZZA, 'Poulet Curry', 'Lasagne'], // the numbers themselves count, too
        ['günstiger als 7', 'Penne', 'Lentil salad', 'Preiselbeer Dessert', 'Small soup'],
        ['nicht mehr als 6 Franken', 'Lentil salad', 'Preiselbeer Dessert', 'Small soup'],
        ['leichter als 450', 'Turkey steak', 'Lentil salad', 'Small soup'],
        ['teurer als 10', 'Turkey steak', 'Poulet Curry', 'Lasagne'],
        ['fish'], // the rice for sushi is none
        ['sushi rice', 'Turkey steak'],
        ['40g protein', 'Turkey steak', 'Poulet Curry', 'Lasagne'], // at least
        ['protein > 40', 'Turkey steak', 'Poulet Curry', 'Lasagne'],
        ['7 chf', 'Penne', 'Lentil salad', 'Preiselbeer Dessert', 'Small soup'], // at most
        ['CHF 7', 'Penne', 'Lentil salad', 'Preiselbeer Dessert', 'Small soup'],
        ['7.-', 'Penne', 'Lentil salad', 'Preiselbeer Dessert', 'Small soup'],
        ['sieben Franken', 'Penne', 'Lentil salad', 'Preiselbeer Dessert', 'Small soup'],
        ['zwischen 7 und 10 Franken', PIZZA, 'Penne', 'Poulet Curry'],
        ['400-500 kcal', 'Turkey steak', 'Lentil salad', 'Preiselbeer Dessert'],
        ['mind. 40g eiweiss max. 700 kcal', 'Turkey steak', 'Poulet Curry'],
        ['at least 40 g protein', 'Turkey steak', 'Poulet Curry', 'Lasagne'],
        ['light noodles', 'Penne', 'Lasagne'], // none is light: the lightest first
        // Little and much of every value. What has none is no question of allergens here.
        ...['high fat', 'fat', 'a lot of fat', 'viel Fett', 'fettreich', 'highfat', 'fatty'].map((search) => [search, 'Lasagne', PIZZA]),
        ...['low fat', 'no fat', 'fat free', 'wenig Fett', 'fettarm', 'nicht so fettig'].map((search) => [search, 'Lentil salad', 'Turkey steak', 'Small soup']),
        ['low protein', 'Preiselbeer Dessert', 'Penne', 'Small soup'],
        ['high fibre', 'Turkey steak', 'Lasagne'],
        ['high fat low protein', 'Penne', PIZZA],
        ['low carb under 50'], // grams: no price is that high
        ['high protein over 40', 'Turkey steak', 'Poulet Curry', 'Lasagne'],
        ['high fat under 10', PIZZA], // francs
        // Of two that contradict each other, the last counts.
        ['high fat low fat', 'Lentil salad', 'Turkey steak', 'Small soup'],
        ['low fat high fat', 'Lasagne', PIZZA],
        ['light hungry', 'Lasagne', PIZZA],
        ['under 7 over 10 francs', 'Turkey steak', 'Poulet Curry', 'Lasagne'],
        ['over 10 under 5 francs', 'Preiselbeer Dessert', 'Small soup'],
        ['under 5 francs under 7 francs', 'Penne', 'Lentil salad', 'Preiselbeer Dessert', 'Small soup'],
        ['10-12 francs 6-7 francs', 'Penne', 'Lentil salad'],
        ['over 6 under 10 francs', PIZZA, 'Penne', 'Poulet Curry', 'Lentil salad'], // no contradiction
        ['low fat under 25 g', 'Turkey steak', 'Lentil salad', 'Preiselbeer Dessert', 'Small soup'],
      ]);
      // Two limits are no typing error, and one that follows a word doesn't keep it from being corrected.
      await found(page, 'more than 30 protein billiger als 10');
      assert.equal(await text(page, '#search-note'), '≥ 30 g protein · ≤ CHF 10.00 · only dishes with nutrition values');
      assert.deepEqual(await found(page, 'lasange under 12'), ['Lasagne']);
      assert.equal(await text(page, '#search-note'), 'Results for “lasagne” · ≤ CHF 12.00');
      await found(page, 'saturated fat'); // a word of a name is no typing error
      assert.equal(await text(page, '#search-note'), 'Low saturated fat · only dishes with nutrition values');
      await found(page, 'high calorie under 950 kcal');
      assert.deepEqual(await page.$$eval('.dish:not([hidden])', (dishes) => dishes.map((d) => d.querySelectorAll('.goal-value').length)), [1], 'the calories show twice');
      await found(page, 'light with a lot of protein');
      const values = () => page.$$eval('.dish:not([hidden]) .goal-value [lang="en"]', (list) => list.map((x) => x.textContent));
      assert.deepEqual(await values(), ['450 kcal', '45 g protein', '650 kcal', '40 g protein']);
      assert.equal(await text(page, '#search-note'), 'Fewer calories · High protein · only dishes with nutrition values');
      await found(page, '');
      assert.deepEqual(await values(), []);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a search never guesses what a dish is without, but leads to the allergen filter', async () => {
    const s = await openWith();
    try {
      const { page } = s;
      for (const search of ['without nuts', 'ohne Nüsse', 'nut free', 'nut-free', 'glutenfrei', 'nussfreies', 'no nuts', 'keine Nüsse', 'kei Nüss', 'ohni Nüss', 'nut allergy', 'salad without nuts', 'witout nuts', 'not spicy',
        'nussallergie', 'zöliakie', 'halal', 'helal', 'i hate mushrooms', 'i don’t like nuts', 'anything but curry', 'no 🥜',
        '-nuts', '- nuts', 'salad -nuts', 'w/o nuts', 'wo nuts', 'salad wo nuts', 'nüt mit nuss']) {
        assert.deepEqual(await found(page, search), [], search);
        assert.match(await text(page, '#no-results'), /can't leave out ingredients/, search);
        assert.equal(await page.isVisible('#empty-all'), false, search);
      }
      await page.waitForTimeout(500);
      assert.equal(await page.isVisible('#upcoming'), false, 'nor on the days ahead');
      // A name of two words with a hyphen is no minus.
      assert.deepEqual(await found(page, 'low-carb salad'), ['Lentil salad']);
      // The button opens the filter; the search goes on with the rest.
      await found(page, 'salad without nuts');
      await page.click('#empty-settings');
      await page.waitForSelector('#settings .sheet-page[data-page="hide"]:not([hidden])');
      assert.equal(await page.inputValue('#search'), 'salad');
      await page.click('#settings [data-setting="hide"] button[value="nuts"]');
      assert.deepEqual(await page.$$eval('.dish', (dishes) => dishes.filter((d) => !d.hidden).map((d) => d.dataset.name)), []);
      // A wish or a word that means the same never brings back what is filtered out.
      await page.evaluate(() => document.getElementById('settings').close());
      for (const search of ['light', 'vegan', 'lentils', 'cheap', '']) assert.ok(!(await found(page, search)).includes('Lentil salad'), search);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a search knows places, everyday words, weeks and emoji, and corrects no word into another one', async () => {
    const s = await openWith();
    try {
      const { page } = s;
      const canteen = await page.$eval('.canteen', (el) => el.dataset.id);
      assert.equal(canteen, 'polyterrasse');
      const all = DISHES.map(([name]) => name);
      await checkAll(page, [
        ['cow', 'Lasagne'],
        ['Geflügel', 'Turkey steak', 'Poulet Curry'],
        ['piza', PIZZA],
        ['🍕', PIZZA],
        ['paella'], // not "alla"
        ['wein'], // not "Schwein"
        ['wo gits hüt pizza pls', PIZZA],
        ['this week pizza', PIZZA],
        ['next week pizza'],
        // No minus, nor "wo" for "without".
        ['wo Pizza', PIZZA],
        ['mozzarella-basil', PIZZA],
        ['pizza - basil', PIZZA],
      ]);
      for (const search of ['something heavy', 'etwas deftiges']) {
        assert.equal((await found(page, search))[0], 'Lasagne', search);
        assert.match(await text(page, '#search-note'), /^More calories/);
      }
      for (const search of ['polymensa', 'eth zentrum', 'near hg']) assert.deepEqual((await found(page, search)).sort(), [...all].sort(), search);
      for (const search of ['uzh', 'eth hönggerberg']) assert.deepEqual(await found(page, search), [], search);
      // Only what a canteen serves that is open now: at 10:00 none is.
      const open = await page.$eval('.canteen', (el) => el.dataset.hours);
      await s.context.clock.setFixedTime(zurichAt(open.slice(0, 5)));
      assert.deepEqual(await found(page, 'pizza open now'), [PIZZA]);
      await s.context.clock.setFixedTime(zurichAt('03:00'));
      assert.deepEqual(await found(page, 'pizza now open'), []);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('while a word is being typed, the page waits for it rather than showing nothing', async () => {
    const s = await openWith();
    try {
      const { page } = s;
      for (const search of ['light protein', 'something with rice', 'no meat', 'unter 7 franken', 'chicken']) {
        for (let end = 1; end <= search.length; end++) {
          const typed = search.slice(0, end);
          assert.notDeepEqual(await found(page, typed), [], `"${typed}"`);
        }
      }
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('a search for a meal or a day finds it on the days ahead, and today\'s menus where it is today', async () => {
    const s = await openWith();
    try {
      const { page } = s;
      const ahead = () => page.$$eval('#upcoming:not([hidden]) .upcoming-dish', (rows) => [...new Set(rows.map((row) => row.dataset.day))]);
      const day = (days) => new Date(Date.now() + days * 86400000);
      assert.deepEqual(await found(page, 'heute Poulet'), ['Poulet Curry']);
      assert.deepEqual(await found(page, 'lunch chicken'), ['Poulet Curry']);
      await page.waitForTimeout(400);
      for (const [search, days] of [['chicken tomorrow', 1], [`${day(2).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'Europe/Zurich' })} chicken`, 2]]) {
        assert.deepEqual(await found(page, search), [], search);
        await page.waitForTimeout(600);
        assert.deepEqual(await ahead(), [day(days).toLocaleDateString('en-CA', { timeZone: 'Europe/Zurich' })], search);
        assert.equal(await page.isVisible('#no-results'), false, 'it is found, only not on this page');
      }
      // No canteen serves dinner here: that is said.
      assert.deepEqual(await found(page, 'chicken dinner'), []);
      await page.waitForTimeout(600);
      assert.deepEqual(await ahead(), []);
      assert.equal(await page.isVisible('#no-results'), true);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('the empty search bar says what can be searched for, another example each time it opens', async () => {
    const s = await openWith();
    try {
      const { page } = s;
      const hint = () => page.$eval('.search-hint', (el) => [...el.querySelectorAll('[lang="en"]')].map((x) => x.textContent).join(''));
      const first = await hint();
      assert.match(first, /^Search • try “\S.*”$/);
      await page.waitForTimeout(5000);
      assert.equal(await hint(), first, 'it stays while the search is open');
      await page.click('#open-search');
      await page.waitForFunction(() => !('search' in document.documentElement.dataset));
      assert.equal(await hint(), first);
      await page.click('#open-search');
      const second = await hint();
      assert.match(second, /^Search • try “\S.*”$/);
      assert.notEqual(second, first);
      await page.waitForTimeout(700);
      assert.equal(await hint(), second);
      await page.fill('#search', 'pizza');
      assert.equal(await page.isVisible('.search-hint'), false);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });

  test('the days ahead are searched the same way, and show the values asked about', async () => {
    const s = await openWith();
    try {
      const { page } = s;
      const ahead = async (search) => {
        await found(page, search);
        await page.waitForTimeout(600);
        return page.$$eval('.upcoming-day:last-child .upcoming-dish', (rows) => rows.map((row) => [row.querySelector('.name-text').textContent, ...[...row.querySelectorAll('.goal-value [lang="en"]')].map((x) => x.textContent)]));
      };
      assert.deepEqual(await ahead('chicken'), [['Poulet Curry']]);
      assert.deepEqual(await ahead('light with protein'), [['Turkey steakTrutensteak', '450 kcal', '45 g protein'], ['Poulet Curry', '650 kcal', '40 g protein']]);
      assert.deepEqual(s.errors, []);
    } finally {
      await s.close();
    }
  });
});
