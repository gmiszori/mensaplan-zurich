// ---- the saved menus ----

// showSaved makes the part "Data" work: the menus of a day, or all dishes ever saved, from
// /admin/saved.json (saved.go). They are fetched when the part is first shown, and whenever
// something else is asked for; the page's updates leave them alone.
function showSaved() {
  const root = document.getElementById('saved');
  const [date, find, canteen, note, list] = ['input[type="date"]', '.saved-find', '.saved-canteen', '.saved-note', '.saved-list'].map((s) => root.querySelector(s));
  const modes = [...root.querySelectorAll('[data-list]')];
  const steps = [...root.querySelectorAll('[data-day-step]')];
  let mode = 'day';
  let days = []; // every day with menus
  let menus = null; // the answer for the day shown
  let asked = 0; // the number of the latest question: answers to earlier ones are dropped

  const MEALS = [['lunch', 'Lunch'], ['dinner', 'Dinner']];
  const dayName = (day) => `${WEEKDAYS[weekdayOf(day)].slice(0, 3)} ${dayMonth(day)}${day.slice(0, 4)}`;
  const german = (text) => (text.de && text.de !== text.en && text.en ? text.de : '');
  const name = (text) => esc(text.en || text.de || 'no name');
  const francs = (v) => (v ? v.toFixed(2) : '–');

  // facts lists everything saved about a dish.
  function facts(d) {
    const n = d.nutrition;
    const prices = d.prices || {};
    return [
      ['German', german(d.name)],
      ['With', d.description?.en || d.description?.de],
      ['With, German', german(d.description || {})],
      ['Counter', d.line?.en || d.line?.de],
      ['Diet', d.diet || 'unknown'],
      ['Allergens', d.allergens?.join(', ') || 'none named'],
      ['Prices', `${francs(prices.student)} students, ${francs(prices.staff)} staff, ${francs(prices.external)} others${d.per100g ? ', per 100 g' : ''}`],
      ['Nutrition', n && `${Object.entries(n.per100g).map(([key, v]) => `${key} ${+v.toFixed(1)} ${key === 'energy' ? 'kcal' : 'g'}`).join(', ')}, per 100 g`],
      ['Portion', n?.portionGrams && `${Math.round(n.portionGrams)} g`],
      ['Photo', d.photo],
    ].filter(([, text]) => text).map(([what, text]) => `<dt>${what}</dt><dd>${esc(text)}</dd>`).join('');
  }

  const dishLine = (d) => `<li><details><summary><span class="saved-name">${name(d.name)}</span><span class="saved-end">${francs(d.prices?.student)}</span></summary><dl>${facts(d)}</dl></details></li>`;

  function drawDay() {
    const shown = menus.canteens.filter((c) => !canteen.value || c.id === canteen.value);
    let n = 0;
    list.innerHTML = shown.map((c) => `<section class="saved-place"><h3>${esc(c.name)}</h3>${MEALS.map(([key, title]) => {
      const { dishes = [], from, to } = c[key];
      n += dishes.length;
      return dishes.length ? `<p class="label">${title}${from ? ` ${esc(from)}–${esc(to)}` : ''}</p><ul>${dishes.map(dishLine).join('')}</ul>` : '';
    }).join('')}</section>`).join('');
    const where = menus.archived ? 'from the archive' : 'from the menus the site shows';
    note.textContent = n ? `${dayName(menus.day)}: ${count(n)} ${n === 1 ? 'dish' : 'dishes'} in ${shown.length} ${shown.length === 1 ? 'canteen' : 'canteens'}, ${where}. The price is the students'.` : `Nothing saved for ${dayName(menus.day)}${canteen.value ? ' in this canteen' : ''}.`;
  }

  function drawDishes({ total, dishes, unreadable }) {
    list.innerHTML = `<ul class="saved-dishes">${dishes.map((d) => {
      const more = d.times - d.served.length;
      const served = d.served.map((s) => `<li><button type="button" data-day="${esc(s.date)}">${esc(dayName(s.date))}</button> ${esc(s.canteen)} <span class="muted">${esc(s.meal)}</span></li>`).join('');
      const also = german(d.name);
      return `<li><details><summary><span class="saved-name">${name(d.name)}${also ? ` <span class="muted">${esc(also)}</span>` : ''}</span><span class="saved-end">${count(d.times)}×</span></summary><p class="muted">First on ${esc(dayName(d.first))}. A day opens its menus.</p><ul class="served">${served}</ul>${more ? `<p class="muted">and ${count(more)} earlier</p>` : ''}</details></li>`;
    }).join('')}</ul>`;
    const found = total ? `${count(total)} different ${total === 1 ? 'dish' : 'dishes'}, those on the most menus first${total > dishes.length ? `; the first ${dishes.length} are listed` : ''}.` : 'No dish found.';
    note.textContent = found + (unreadable ? ` ${unreadable} archived ${unreadable === 1 ? 'day' : 'days'} could not be read.` : '');
  }

  function drawSteps() {
    const day = date.value;
    for (const b of steps) b.disabled = !days.some((d) => (b.dataset.dayStep < 0 ? d < day : d > day));
  }

  async function load() {
    const number = ++asked;
    const question = mode === 'day' ? { day: date.value } : { find: find.value.trim(), canteen: canteen.value };
    root.classList.add('loading');
    try {
      const response = await fetch(`/admin/saved.json?${new URLSearchParams(question)}`, { cache: 'no-store', credentials: 'same-origin' });
      if (!response.ok) throw new Error(response.status);
      const answer = await response.json();
      if (number !== asked) return;
      if (mode === 'dishes') drawDishes(answer);
      else {
        menus = answer;
        days = answer.days;
        date.value = answer.day;
        if (days.length) [date.min, date.max] = [days[0], days.at(-1)];
        drawDay();
        drawSteps();
      }
    } catch {
      if (number !== asked) return;
      list.innerHTML = '';
      menus = null;
      note.textContent = 'The server did not answer: reload the page';
    } finally {
      if (number === asked) root.classList.remove('loading');
    }
  }

  function setMode(to) {
    mode = to;
    for (const b of modes) b.setAttribute('aria-pressed', String(b.dataset.list === mode));
    root.querySelector('.saved-day').hidden = mode !== 'day';
    find.hidden = mode !== 'dishes';
    list.innerHTML = '';
    note.textContent = '';
    load();
  }

  for (const b of modes) b.addEventListener('click', () => { if (b.dataset.list !== mode) setMode(b.dataset.list); });
  for (const b of steps) {
    b.addEventListener('click', () => {
      const day = b.dataset.dayStep < 0 ? days.findLast((d) => d < date.value) : days.find((d) => d > date.value);
      if (!day) return;
      date.value = day;
      load();
    });
  }
  date.addEventListener('change', () => { if (date.value) load(); });
  canteen.addEventListener('change', () => { if (mode === 'day' && menus) drawDay(); else load(); });
  let typing;
  find.addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(load, 300);
  });
  list.addEventListener('click', (e) => {
    const day = e.target.closest('button[data-day]')?.dataset.day;
    if (!day) return;
    date.value = day;
    setMode('day');
    root.scrollIntoView({ block: 'start' });
  });
  document.getElementById('data').addEventListener('shown', () => { if (!asked) load(); });
}
