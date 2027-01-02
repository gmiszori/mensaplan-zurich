// ---------- the search ----------
//
// A search is read once (readSearch): its words, each with all the words that mean the same (see
// words.js), and what it wishes for: a diet, values ("light", "a lot of protein", "under 8 francs").
// findDishes then looks for it in a list of dishes, the day's or those of the days ahead. All of it
// happens here in the browser, so it is instant, works offline, and nothing of it leaves the device.
//
// In a canteen, what has the words in its name comes first, then in its description, then what only
// usually fits. A wish for a value takes the best third of the dishes that fit the settings, with two
// wishes those in the better half for both, the best first.

// searchable is a text as the search compares it: in lowercase, without accents, "ü" and "ue" as "u",
// and one space around each word. So "creme" finds "Crème", "gemuese" finds "Gemüse", and all is the
// same in the Informatiker mode, which writes ae for ä and _ between words (see nerdText).
const searchable = (s) => ` ${foldText(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
const foldText = (s) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
  .replaceAll('ß', 'ss').replace(/([aou])e/g, '$1');
const wordsOf = (s) => searchable(s).split(' ').filter(Boolean);

// The groups of words.js, by each of their names: what finds the group, and what is related to it.
const GROUPS_BY_NAME = new Map();
const asPattern = (s) => s.split('_').map(foldText).join(' ');
for (const line of WORD_GROUPS) {
  const [names, more = [], related = []] = line.split('|').map((part) => part.trim().split(/\s+/).filter(Boolean));
  const own = names.filter((name) => !name.startsWith('-') && name.length > 4);
  const group = { same: [...own, ...more].map(asPattern), related: related.map(asPattern) };
  for (const name of names) {
    const key = asPattern(name.replace('-', ''));
    GROUPS_BY_NAME.set(key, [...(GROUPS_BY_NAME.get(key) || []), group]);
    if (name.startsWith('-')) group.strict = true;
  }
}

// The canteens of PLACES by each of their names, and what a canteen is called by its id.
const PLACE_NAMES = new Set();
const CALLED = new Map();
for (const line of PLACES) {
  const [names, ids] = line.split('|').map((part) => part.trim().split(/\s+/));
  for (const name of names.map(asPattern)) {
    PLACE_NAMES.add(name);
    for (const id of ids) CALLED.set(id, `${CALLED.get(id) || ''} ${name} `);
  }
}

// What a phrase means otherwise: { wishes, diets, meal, day }, the day as a word of DAY_WORDS or a
// weekday's number, and open for the canteens open now.
const MEANINGS = new Map();
function addMeaning(names, add) {
  for (const name of names.split(' ')) {
    const key = asPattern(name);
    const meaning = MEANINGS.get(key) || { wishes: [], diets: [] };
    add(meaning);
    MEANINGS.set(key, meaning);
  }
}
const addWish = (names, wish) => addMeaning(names, (m) => { if (!m.wishes.includes(wish)) m.wishes.push(wish); });
for (const [wish, names] of Object.entries(WISHES)) addWish(names, wish);
for (const [diet, names] of Object.entries(DIET_NAMES)) addMeaning(names, (m) => m.diets.push(diet));
for (const [meal, names] of Object.entries(MEAL_WORDS)) addMeaning(names, (m) => { m.meal = meal; });
for (const [day, names] of Object.entries(DAY_WORDS)) addMeaning(names, (m) => { m.day = day; });
WEEKDAY_WORDS.forEach((names, day) => addMeaning(names, (m) => { m.day = day; }));
addMeaning('open_now now_open jetzt_offen jetzt_geoffnet', (m) => { m.open = true; });
addMeaning('tonight heute_abend', (m) => { Object.assign(m, { meal: 'dinner', day: 'today' }); });
// Names of several words are often written as one: "cordonbleu", "lowcarb".
for (const names of [GROUPS_BY_NAME, MEANINGS]) {
  for (const [name, value] of [...names]) {
    const joined = name.replaceAll(' ', '');
    if (!names.has(joined)) names.set(joined, value);
  }
}
// "low fat", "viel Zucker": after the others, as LITTLE and MUCH have those written as one themselves.
for (const [little, much, names] of VALUE_NAMES) {
  for (const name of names.split(' ')) {
    addWish(LITTLE.replaceAll('*', name), little);
    if (much) addWish(MUCH.replaceAll('*', name), much);
  }
}
// Also with an ending, as in "öppis billigs".
const meaningOf = (phrase) => MEANINGS.get(phrase) || (phrase.length > 5 ? MEANINGS.get(phrase.replace(/(?:e[nrs]?|s)$/, '')) : undefined);
const wordSet = (list) => new Set(list.split(' ').map(asPattern));
const FILLERS = wordSet(FILLER_WORDS);
const LEAVES_OUT = wordSet(LEAVE_OUT);
const UNSAID = wordSet(NEVER_SAID);
const LONGEST_PHRASE = Math.max(...[...MEANINGS.keys(), ...GROUPS_BY_NAME.keys(), ...PLACE_NAMES].map((name) => name.split(' ').length));

// ---- reading a search ----

// The text of a search with the SHORT_FORMS written out, and "don't" as one word. A minus before a word
// leaves it out, "-nuts", at the start also "- nuts"; not one within a word, "low-carb".
const SHORT = Object.entries(SHORT_FORMS).map(([form, meant]) => [new RegExp(/^[a-z]/.test(form) ? `\\b${form}\\b` : form, 'gu'), /^[a-z]/.test(form) ? meant : ` ${meant} `]);
const writtenOut = (text) => SHORT.reduce((s, [form, meant]) => s.replace(form, meant), foldText(text.replace(/(?:^\s*[-−]\s*|\s[-−])(?=\p{L})/gu, ' without ')).replace(/(\p{L})['’]t(?!\p{L})/gu, '$1t'));

// How much a dish may cost or have: "under 8 francs", "at least 30 g protein", "protein > 30",
// "500-700 kcal", or only "10 chf" (at most) and "40 g protein" (at least). A number alone is a price,
// or calories if no meal costs that much; "cheaper than" and "lighter than" say it themselves.
const AT_MOST = 'under|below|up to|max|maximum|maximal|less than|fewer than|(?:not|no) more than|cheaper than|lighter than|at most|unter|bis|bis zu|hochstens|weniger als|nicht mehr als|gunstiger als|billiger als|leichter als|<=?|≤';
const AT_LEAST = 'over|above|at least|mind|min|minimum|mindestens|more than|(?:not|no) less than|more expensive than|uber|mehr als|nicht weniger als|teurer als|>=?|≥';
const UNIT_NAMES = {
  lessSatFat: 'saturated fat|saturates|gesattigte fettsauren', moreFibre: 'fib(?:re|er)|ballaststoffe?',
  protein: 'protein|eiweiss', fat: 'fat|fett', carbs: 'carbs?|kohlenhydrate?', sugar: 'sugar|zucker', salt: 'salt|salz',
  lessEnergy: 'kcal|cal|calories|kalorien', price: 'chf|fr|franken|francs?|stutz',
};
const unitGoal = (unit) => Object.keys(UNIT_NAMES).find((goal) => new RegExp(`(?:^|[\\s\\d.])(?:${UNIT_NAMES[goal]})$`).test(unit));
const LIMITS = (() => {
  const number = '(?:(?:chf|fr)\\.?\\s*)?(\\d+(?:[.,]\\d+)?)';
  const unit = `((?:g|gr|grams?|gramm)?\\s*(?:of\\s+)?(?:${Object.values(UNIT_NAMES).join('|')}))`;
  const end = '(?=[\\s,.!?-]|$)';
  const pattern = (text) => new RegExp(`(?:^|\\s)${text}${end}`);
  return [
    ['range', pattern(`(?:(?:between|zwischen)\\s+${number}\\s*(?:and|und|-|–|bis|to)|(?:from\\s+|von\\s+)?${number}\\s*(?:-|–|bis|to))\\s*${number}\\s*${unit}?`)],
    ['named', pattern(`(${Object.values(UNIT_NAMES).join('|')}|price|preis)\\s*(?:(${AT_MOST})|(${AT_LEAST}))\\.?\\s*${number}\\s*(g|gr|grams?|gramm|${UNIT_NAMES.lessEnergy}|${UNIT_NAMES.price})?`)],
    ['limit', pattern(`(?:(${AT_MOST})|(${AT_LEAST}))\\.?\\s*${number}\\s*${unit}?`)],
    ['amount', pattern(`${number}\\s*${unit}`)],
    ['price', /(?:^|\s)(?:(?:chf|fr)\.?\s*(\d+(?:[.,]\d+)?)(?=[\s,.!?-]|$)|(\d+)\.[-–])/], // also "8.-"
  ];
})();
const LIMIT_WORDS = wordSet('under below max maximum less fewer cheaper lighter at up over above least min minimum unter bis hochstens mindestens uber mehr weniger als than between zwischen chf fr');
const DEAREST = 50;

const NUMBERS = ['five funf', 'six sechs', 'seven sieben', 'eight acht', 'nine nun', 'ten zehn', 'eleven elf', 'twelve zwolf', 'thirteen dreizehn', 'fourteen vierzehn', 'fifteen funfzehn'];
const NUMBER_WORDS = new RegExp(`\\b(${NUMBERS.join(' ').replaceAll(' ', '|')})(?=\\s+(?:${UNIT_NAMES.price})\\b)`, 'g');

// takeLimits takes them out of a text: { limits, left }, the limits each { goal, value, most }. Of
// those that contradict each other, the last counts: "under 8 over 10 francs" is over 10, "under 8
// under 12" under 12. "Over 5 under 10" doesn't.
function takeLimits(text) {
  let limits = [];
  // "ten francs", "zehn Franken"
  let left = text.replace(NUMBER_WORDS, (_, word) => String(NUMBERS.findIndex((names) => names.split(' ').includes(word)) + 5));
  const add = (goal, written, most) => {
    const value = parseFloat(written.replace(',', '.'));
    limits = limits.filter((limit) => limit.goal !== goal || (limit.most !== most && (most ? limit.value <= value : limit.value >= value)));
    limits.push({ goal, value, most });
  };
  const goalOf = (unit, value, word = '') => unitGoal(unit || '') || (/light|leicht/.test(word)
    || (parseFloat(value) > DEAREST && !/cheap|gunstig|billig|expensive|teur/.test(word)) ? 'lessEnergy' : 'price');
  for (;;) {
    // The one that begins first, of those the first in the list.
    let first = null;
    for (const [kind, pattern] of LIMITS) {
      const found = left.match(pattern);
      if (!found || (first && found.index >= first.found.index)) continue;
      if (kind === 'named') {
        // "high protein under 10", "low fat under 10": that is the price, but not in "low carb under
        // 50". And "fat under 10 chf".
        const goal = /pr[ei]/.test(found[1]) ? 'price' : unitGoal(found[1]);
        const isWish = MEANINGS.has(`${wordsOf(left.slice(0, found.index)).at(-1)} ${found[1]}`);
        const isPrice = isWish && found[2] && !found[5] && parseFloat(found[4]) <= 25;
        if ((goal === 'protein' && found[2]) || isPrice || (goal !== 'price' && unitGoal(found[5] || '') === 'price')) continue;
        first = { kind, found, isWish };
        continue;
      }
      first = { kind, found };
    }
    if (!first) return { limits, left };
    const { kind, found } = first;
    if (kind === 'range') {
      const goal = goalOf(found[4], found[3]);
      add(goal, found[1] ?? found[2], false);
      add(goal, found[3], true);
    } else if (kind === 'named') {
      add(/pr[ei]/.test(found[1]) ? 'price' : unitGoal(found[1]), found[4], found[2] !== undefined);
    } else if (kind === 'limit') {
      add(goalOf(found[4], found[3], found[1] || found[2]), found[3], found[1] !== undefined);
    } else if (kind === 'amount') {
      const goal = unitGoal(found[2]);
      add(goal, found[1], goal !== 'protein' && goal !== 'moreFibre');
    } else {
      add('price', found[1] ?? found[2], true);
    }
    const before = left.slice(0, found.index);
    // "low fat under 10 g": the limit says it all.
    left = `${first.isWish ? before.replace(/\S+\s*$/, '') : before} ${left.slice(found.index + found[0].length)}`;
  }
}

// While a word is being typed, it may be the beginning of one that means something, "prot" or "no me":
// if nothing is found with it, it doesn't count yet (see findDishes), rather than the page being
// empty for a moment.
const PHRASES = [...FILLERS, ...LEAVES_OUT, ...LIMIT_WORDS, ...MEANINGS.keys(), ...GROUPS_BY_NAME.keys(), ...PLACE_NAMES,
  'francs', 'franken', 'calories', 'kalorien', 'weniger als', 'mehr als', 'less than', 'more than', 'at most', 'at least'];
const beginsPhrase = (words) => {
  const typed = words.join(' ');
  return PHRASES.some((phrase) => phrase.length > typed.length && phrase.startsWith(typed));
};

const ENDINGS = /^(?:e|n|en|er|es|s|ern)$/; // of a plural, or a case in German
// The groups a word names, also in the plural; with unfinished, those with a name that begins so.
function groupsNamed(word, unfinished) {
  if (GROUPS_BY_NAME.has(word)) return GROUPS_BY_NAME.get(word);
  const found = [];
  for (const [name, groups] of GROUPS_BY_NAME) {
    const plural = name.length > 2 && word.startsWith(name) && ENDINGS.test(word.slice(name.length));
    if (plural || (unfinished && word.length > 3 && name.startsWith(word))) found.push(...groups);
  }
  return [...new Set(found)];
}

// A term is a word looked for: in the dish's name or its description as typed or as one of the words
// that mean the same, or as one that is only related. Of a short name of a group, like "ei" or
// "rice", only the group counts: as typed, it is in "Reis" and "licorice", too. Any other short word
// has to begin or end one: "bier" isn't in "Probieren".
function termFor(word, unfinished) {
  const groups = groupsNamed(word, unfinished);
  const only = GROUPS_BY_NAME.has(word) && (word.length <= 4 || groups.some((group) => group.strict));
  const typed = word.length > 4 ? [word] : [` ${word}`, `${word} `];
  return {
    typed,
    same: [...(only ? [] : typed), ...groups.flatMap((group) => group.same)],
    related: groups.flatMap((group) => group.related),
  };
}

// Whether a word, or how it begins, is in the lists: then it is meant as it is, though no menu has it.
const PATTERNS = [...new Set([...GROUPS_BY_NAME.values()].flat().flatMap((group) => [...group.same, ...group.related]))].map((pattern) => pattern.trim());
// Also those only of names of several words, as "saturated".
const NAME_WORDS = new Set([...MEANINGS.keys(), ...GROUPS_BY_NAME.keys(), ...PLACE_NAMES].flatMap((name) => name.split(' ')));
const isKnown = (word) => NAME_WORDS.has(word) || FILLERS.has(word) || LEAVES_OUT.has(word) || LIMIT_WORDS.has(word) || meaningOf(word) !== undefined
  || PATTERNS.some((pattern) => pattern.startsWith(word));
// Leaving something out in one word, as "glutenfrei", "nutfree" and "Nussallergie"; so do "halal" and
// the like, which no menu says of a dish.
const isWithout = (word) => UNSAID.has(word) || /^.{2,}allergi(?:e|en|ker)$/.test(word) || /^.{3,}frei(?:e[rns]?)?$/.test(word)
  || /^(?:gluten|lactose|dairy|milk|nut|egg|soy|fish)free$/.test(word);

// The dates of a day named: the next one, today included; a week's up to its Sunday.
function daysNamed(day) {
  const at = (days) => isoDate(Date.now() + days * 24 * 60 * 60 * 1000);
  if (day === 'today' || day === 'tomorrow') return [at(day === 'today' ? 0 : 1)];
  const weekday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();
  const next = [0, 1, 2, 3, 4, 5, 6].map(at);
  const sunday = next.findIndex((date) => weekday(date) === 0);
  if (day === 'thisWeek') return next.slice(0, sunday + 1);
  if (day === 'nextWeek') return next.map((_, i) => at(sunday + 1 + i));
  return next.filter((date) => (day === 'weekend' ? [0, 6].includes(weekday(date)) : weekday(date) === day));
}

function parseSearch(text, corrected = new Map()) {
  const { limits, left } = takeLimits(writtenOut(text));
  const query = { blank: text.trim() === '', terms: [], diets: [], wishes: [], wished: [], limits, leavesOut: false, corrected };
  const finished = /\s$/.test(left); // the last word: whitespace follows, or a limit did
  const words = wordsOf(left).flatMap((word) => (corrected.get(word) ?? word).split(' '));
  // Several words in a row of a dish's name mean that dish, where it is served: "Turkey Cordon Bleu",
  // or two with a wish in them, "Protein Bowl".
  const wishful = words.some((word) => meaningOf(word)?.wishes.length > 0);
  if (words.length > (wishful ? 1 : 2) && inSomeName(words)) query.exact = ` ${words.join(' ')}`;
  let either = false; // after "or"
  const skipped = [];
  for (let i = 0; i < words.length;) {
    let length = Math.min(LONGEST_PHRASE, words.length - i);
    let phrase = '';
    for (; length > 0; length--) {
      phrase = words.slice(i, i + length).join(' ');
      if (meaningOf(phrase) || (length > 1 && GROUPS_BY_NAME.has(phrase)) || PLACE_NAMES.has(phrase)) break;
    }
    const last = i + Math.max(length, 1) === words.length;
    const word = words[i];
    const rest = words.slice(i);
    if (length === 0 && !finished && rest.length > 1 && beginsPhrase(rest)) return query;
    if (length > 0 && meaningOf(phrase)) {
      const { wishes, diets, meal, day, open } = meaningOf(phrase);
      // Of two wishes for the same value, the last counts: "high fat low fat" is low fat.
      const others = query.wishes.filter((wish) => !wishes.some((later) => GOALS[later].at === GOALS[wish].at));
      query.wishes = [...others, ...wishes];
      if (wishes.length) query.wished.push(` ${phrase} `);
      query.diets.push(...diets);
      if (meal) query.meal = meal;
      if (day !== undefined) query.days = daysNamed(day);
      if (open) query.open = true;
    } else if (length > 0 && PLACE_NAMES.has(phrase)) {
      const term = { typed: [` ${phrase} `], same: [], related: [] };
      if (either) for (const key of Object.keys(term)) query.terms.at(-1)[key].push(...term[key]);
      else query.terms.push(term);
    } else if ((LEAVES_OUT.has(word) && (i > 0 || !(last || /^fre/.test(word))) && !(last && !finished && word.length < 4)) || isWithout(word)) {
      query.leavesOut = true;
      delete query.exact;
      query.before = /^(?:without|no|ohn[ei]|kei|not|nicht|minus|except|ausser|sans)/.test(word) ? words.slice(0, i).join(' ') : '';
      return query;
    } else if (LEAVES_OUT.has(word) && last && finished) {
      return query; // without what is still to come
    } else if (word === 'or' || word === 'oder') {
      either = query.terms.length > 0;
      i++;
      continue;
    } else if (length === 0 && last && LIMIT_WORDS.has(word)) {
      return query; // the number is still to come
    } else if (length === 0 && FILLERS.has(word)) {
      skipped.push(word);
    } else if (/^\d+$/.test(word) && !onSomeMenu(word)) {
      // a number that says nothing, or not yet: "40 g pro"
    } else {
      const term = termFor(length > 0 ? phrase : word, last && !finished);
      if (last && !finished && !either && length === 0 && !GROUPS_BY_NAME.has(word) && beginsPhrase([word])) query.unfinished = term;
      if (either) for (const key of Object.keys(term)) query.terms.at(-1)[key].push(...term[key]);
      else query.terms.push(term);
    }
    either = false;
    i += Math.max(length, 1);
  }
  // Nothing but a word that says nothing: if it is on a menu, it is looked for after all.
  const saysNothing = ![query.terms, query.diets, query.wishes, limits].some((list) => list.length) && !query.meal && !query.days && !query.open;
  if (saysNothing && words.length === 1) query.terms = skipped.filter(onSomeMenu).map((word) => termFor(word, false));
  return query;
}

// ---- typing errors ----

// How many letters differ between two words, left out, added, another or two swapped; more than most
// counts as Infinity.
function lettersOff(a, b, most) {
  if (Math.abs(a.length - b.length) > most) return Infinity;
  let before = [];
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) next[j] = Math.min(next[j], before[j - 2] + 1);
    }
    [before, row] = [row, next];
  }
  return row[b.length] <= most ? row[b.length] : Infinity;
}

// What a word that is on no menu was meant to be: the known word that differs least, or undefined.
// One letter may be wrong, two in a long word.
function correctWord(word, menuWords) {
  const most = word.length >= 8 ? 2 : 1;
  let best;
  const consider = (known, listed, count) => {
    const off = lettersOff(word, known, most);
    if (off === Infinity) return;
    // Short words are too alike ("beer", "beef"): only two swapped letters are a mistake there, or one
    // left out of a listed name ("piza").
    if (word.length === 4 && !(listed && known.length === 5) && [...word].sort().join('') !== [...known].sort().join('')) return;
    const place = [off, listed ? 0 : 1, known[0] === word[0] ? 0 : 1, -count];
    // The first letter is hardly ever wrong ("paella" isn't "alla"), but swapped or in a long word.
    const swapped = known[0] === word[1] && known[1] === word[0];
    if (known[0] !== word[0] && !swapped && word.length < 8) return;
    const i = best ? place.findIndex((n, k) => n !== best.place[k]) : 0;
    if (i >= 0 && (!best || place[i] < best.place[i])) best = { known, place };
  };
  for (const names of [GROUPS_BY_NAME, MEANINGS, LEAVES_OUT, PLACE_NAMES]) {
    for (const name of names.keys()) if (name.length > 3 && !name.includes(' ')) consider(name, true, 0);
    // "brugers"
    if (names === GROUPS_BY_NAME) for (const name of names.keys()) if (name.length > 4 && !name.includes(' ')) consider(`${name}s`, true, 0);
  }
  for (const [known, count] of menuWords) if (known.length > 3) consider(known, false, count);
  return best?.known;
}

// The two words a German one is made of, as "kartoffel suppe", if both are in the lists.
function partsOf(word) {
  for (let at = 4; at <= word.length - 4; at++) {
    const [first, second] = [word.slice(0, at), word.slice(at)];
    if (groupsNamed(first).length && groupsNamed(second).length) return `${first} ${second}`;
  }
  return undefined;
}

// What the menus say, of the day shown and the days saved: their texts, names, and words with how often.
let menuTexts = { of: null };
function allMenuTexts() {
  const days = Object.keys(dayMenus).length;
  if (menuTexts.of === searchText && menuTexts.days === days) return menuTexts;
  const texts = [...searchText.values()];
  for (const { canteens } of Object.values(dayMenus)) {
    for (const canteen of canteens) for (const dish of [...canteen.lunch, ...canteen.dinner]) texts.push(textOfDish(canteen, dish));
  }
  const words = new Map();
  for (const text of texts) for (const word of text.all.split(' ')) words.set(word, (words.get(word) || 0) + 1);
  words.delete('');
  menuTexts = { of: searchText, days, texts, words };
  return menuTexts;
}
const onSomeMenu = (word) => allMenuTexts().texts.some((text) => text.all.includes(word));
const inSomeName = (words) => {
  const name = ` ${words.join(' ')}`;
  return allMenuTexts().texts.some((text) => text.name.includes(name));
};

// readSearch is what the visitor searches for. A word that is on no menu and in no list is taken for
// a typing error, if a known word is close to it.
let lastRead = { text: null };
function readSearch() {
  // Without a search the texts aren't needed, and preparing those of every day takes a phone a second.
  const menus = state.query.trim() ? allMenuTexts() : null;
  if (lastRead.text === state.query && lastRead.menus === menus) return lastRead.query;
  const corrected = new Map();
  const { left } = takeLimits(writtenOut(state.query));
  const words = wordsOf(left);
  const typing = (i) => i === words.length - 1 && !/\s$/.test(left);
  words.forEach((word, i) => {
    if (typing(i) && beginsPhrase([word])) return;
    if (word.length < 4 || /\d/.test(word) || isKnown(word) || isWithout(word) || groupsNamed(word, typing(i)).length || onSomeMenu(word)) return;
    const meant = partsOf(word) ?? correctWord(word, menus.words);
    if (meant) corrected.set(word, meant);
  });
  lastRead = { text: state.query, menus, query: parseSearch(state.query, corrected) };
  return lastRead.query;
}

// ---- the dishes ----

// The words for a diet, in both languages. What is vegan is vegetarian, too.
const DIET_WORDS = { vegan: ['vegan', 'vegetarian'], vegetarian: ['vegetarian'] };
const dietWords = (diet) => (diet === 'fish' ? 'fish'
  : (DIET_WORDS[diet] || []).flatMap((key) => [allTexts.en?.[key], allTexts.de?.[key]]).join(' '));

const campusName = (id) => document.querySelector(`#settings [data-setting="campuses"] button[value="${CSS.escape(id || '')}"]`)?.textContent ?? '';

// What the search looks in: a dish's name, the rest (its description, its diet), and its canteen with
// the campus. "Sushi rice" is written in one word, like "Sushireis": a chicken bowl with it is no sushi.
function textFor(canteen, name, description, diet) {
  const text = {
    name: searchable(name),
    rest: searchable(`${description} ${dietWords(diet)}`).replace(/sushi (?=rice|reis)/g, 'sushi'),
    canteen: `${searchable(`${canteen.name} ${campusName(canteen.campus)}`)}${CALLED.get(canteen.id) || ''}`,
  };
  text.all = text.name + text.rest + text.canteen;
  return text;
}

// That of a dish of the days ahead (see menusIn in sw.js), worked out once.
const dishTexts = new WeakMap();
function textOfDish(canteen, dish) {
  if (!dishTexts.has(dish)) dishTexts.set(dish, textFor(canteen, `${dish.name} ${dish.nameDe || ''}`, dish.text, dish.diet));
  return dishTexts.get(dish);
}

// That of each dish on the page, with the texts in both languages. Built here from the page's text
// rather than sent by the server a second time.
const bothLanguages = (el) => {
  const spans = el.querySelectorAll('span[lang]');
  return spans.length ? [...spans].map((span) => span.textContent).join(' ') : el.textContent;
};
const buildSearchText = () => new Map([...document.querySelectorAll('.dish')].map((dish) => [dish,
  textFor(dish.closest('.canteen').dataset, bothLanguages(dish.querySelector('.name-text')), bothLanguages(dish.querySelector('.dish-desc')), dish.dataset.diet)]));
let searchText = buildSearchText();
// The dishes of a meal on the page, as findDishes takes them.
const dishesOnPage = (meal) => [...document.querySelectorAll(`.dishes[data-meal="${meal}"] > .dish`)]
  .map((dish) => ({ dish, data: dish.dataset, text: searchText.get(dish), day: body.dataset.date, meal, hours: dish.closest('.canteen').dataset.hours }));

// How well a term fits a dish: 3 in its name, 2 in the rest or its canteen's name, 1 if only related.
function termFits(term, text) {
  const has = (patterns, part) => patterns.some((pattern) => part.includes(pattern));
  if (has(term.same, text.name)) return 3;
  if (has(term.same, text.rest) || has(term.typed, text.canteen)) return 2;
  return has(term.related, text.name) || has(term.related, text.rest) ? 1 : 0;
}

function dietFits(wanted, { data, text }) {
  if (wanted === 'meat') return data.diet === 'meat';
  if (data.diet) return data.diet === 'vegan' || data.diet === wanted;
  return text.all.includes(wanted === 'vegan' ? ' vegan' : ' veg'); // the menu doesn't say more
}

// findDishes looks for a search in dishes, each { data, text, day, meal } with its dataset (or the
// same from a saved page), its text, and when it is served. It gives those found their place: the
// lowest group first, in it the highest score, then the highest fit.
function findDishes(dishes, query) {
  const found = new Map();
  if (query.leavesOut) return found;
  if (query.exact) {
    for (const dish of dishes) if (dish.text.name.includes(query.exact)) found.set(dish, { group: 0, score: 0, fit: 3 });
    if (found.size > 0) return found;
  }
  if (query.unfinished) {
    const { unfinished, ...rest } = query;
    const withIt = findDishes(dishes, rest);
    return withIt.size > 0 ? withIt : findDishes(dishes, { ...rest, terms: rest.terms.filter((term) => term !== unfinished) });
  }
  const value = (dish, goal) => (dish.data.byWeight ? null : goalValue(dish.data, goal));
  for (const dish of dishes) {
    if ((query.days && !query.days.includes(dish.day)) || (query.open && !(dish.day === zurichDate() && isOpen(dish.hours))) || (query.meal && dish.meal !== query.meal)) continue;
    const fits = query.terms.map((term) => termFits(term, dish.text));
    if (fits.includes(0) || !query.diets.every((diet) => dietFits(diet, dish))) continue;
    if (!query.limits.every(({ goal, value: limit, most }) => {
      const v = value(dish, goal);
      return v !== null && (most ? Math.abs(v) <= limit : Math.abs(v) >= limit);
    })) continue;
    found.set(dish, { group: fits.includes(1) ? 2 : 0, score: 0, fit: fits.reduce((sum, fit) => sum + fit, 0) });
  }
  return query.wishes.length ? bestOf(found, dishes, query, value) : found;
}

// bestOf keeps of the dishes found those that are good at what is wished for, compared with all
// the dishes. Of the few that a word leaves, none may be: then all of them stay, the best first.
// What has the words of the wish in its name, like "Protein Buffet", stays as well, after the others.
// Very small ones come last, as in scoreDishes: a soup isn't what most mean by "light".
function bestOf(found, dishes, { wishes, wished, terms, diets, limits }, value) {
  const isSmall = (dish) => parseFloat(dish.data.portion) < SMALL_DISH;
  const all = wishes.map((goal) => dishes.filter((dish) => !isSmall(dish)).map((dish) => value(dish, goal)).filter((v) => v !== null));
  const rated = [...found].flatMap(([dish, place]) => {
    const values = wishes.map((goal) => value(dish, goal));
    if (values.includes(null)) return [];
    const beats = values.map((v, i) => all[i].reduce((sum, other) => sum + (other < v ? 1 : other === v ? 0.5 : 0), 0) / Math.max(all[i].length, 1));
    return [[dish, { ...place, group: place.group + (isSmall(dish) ? 1 : 0), score: beats.reduce((sum, b) => sum + b, 0) }, beats]];
  });
  const least = wishes.length === 1 ? 2 / 3 : 1 / 2;
  let good = rated.filter(([, , beats]) => beats.every((b) => b >= least));
  if (good.length === 0) {
    const narrowed = terms.length + diets.length + limits.length > 0;
    good = rated.sort((a, b) => b[1].score - a[1].score).slice(0, narrowed ? undefined : Math.ceil(rated.length / 6));
  }
  const best = new Map(good.map(([dish, place]) => [dish, place]));
  for (const [dish, place] of found) {
    if (!best.has(dish) && wished.every((words) => dish.text.name.includes(words))) best.set(dish, { ...place, group: place.group + 1 });
  }
  return best;
}

// Whether a search names another day or meal than the page shows ("pizza tomorrow"): then only the
// list of the days ahead can have it.
const isElsewhere = ({ exact, days, meal }) => !exact
  && ((days !== undefined && !days.includes(body.dataset.date)) || (meal !== undefined && meal !== state.meal));

// The order of the places findDishes gives.
const byPlace = (a, b) => (a.group - b.group) || (b.score - a.score) || (b.fit - a.fit);

// The values a search asks about, each once, which show with the dishes (see showGoalValue).
const searchGoals = ({ exact, wishes, limits }) => (exact ? []
  : [...wishes, ...limits.map(({ goal }) => goal)]
    .filter((goal, i, all) => GOALS[goal].at !== undefined && all.findIndex((other) => GOALS[other].at === GOALS[goal].at) === i));

// A word as the menus write it, with its accents: "kurbis" is "kürbis".
function writtenWord(word) {
  for (const el of document.querySelectorAll('.name-text, .dish-desc')) {
    for (const written of el.textContent.toLowerCase().split(/[^\p{L}]+/u)) {
      if (!foldText(written).startsWith(word)) continue;
      for (let end = 1; end <= written.length; end++) if (foldText(written.slice(0, end)) === word) return written.slice(0, end);
    }
  }
  return word;
}

// showSearchNote says above the menus how a search was understood, where that isn't plain to see:
// a corrected word, and the values it goes by.
const searchNote = document.getElementById('search-note');
function showSearchNote(query) {
  const parts = (lang) => {
    const words = [...query.corrected.values()].filter((word) => !word.includes(' ')).map(writtenWord)
      .map((word) => (lang === 'de' ? `«${word}»` : `“${word}”`));
    const amount = ({ goal, value }) => (goal === 'price' ? `CHF ${value.toFixed(2)}` : textIn(lang, GOALS[goal].text).replace('%d', value));
    const list = query.leavesOut ? [] : [
      ...(words.length ? [textIn(lang, 'searchedFor').replace('%d', words.join(', '))] : []),
      ...(query.exact ? [] : query.wishes).map((goal) => textIn(lang, `goal${goal[0].toUpperCase()}${goal.slice(1)}`)),
      ...query.limits.map((limit) => `${limit.most ? '≤' : '≥'} ${amount(limit)}`),
    ];
    if (searchGoals(query).length && !query.leavesOut) list.push(textIn(lang, 'onlyWithValues'));
    return list.join(' · ');
  };
  searchNote.hidden = parts('en') === '';
  if (!searchNote.hidden) searchNote.replaceChildren(...spansInLanguages(parts));
}
