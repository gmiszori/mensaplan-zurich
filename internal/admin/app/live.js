// The parts of the page that show what the server knows; the rest never changes, or is drawn from
// the charts' data.
const MANAGE = ['#live-fetch', '#live-photos'];
const LIVE = ['.tabs a[href="#overview"]', '.tabs a[href="#menus"]', '.tabs a[href="#data"]', '#live-status', '#live-logs', '#live-days', '#live-features-note', '#live-stored', '#live-errors', '#live-allergens', '#live-backups', '.page-meta', ...MANAGE];
const written = new Map(); // by part: its HTML as the server wrote it, without what was opened or marked since
const answered = new Map(); // by part: the number of the latest update shown in it
let updates = 0;
let logLines = ''; // how many lines of warnings and errors to ask for, once "Show more" was clicked
let managing = false; // a fetch under Menus is on: its buttons say so

// swap replaces a part of the page with the one of a page just fetched, and tells the part with
// a "swapped" event. What was open, scrolled and focused in it stays so.
function swap(selector, page) {
  const part = document.querySelector(selector);
  const next = page.querySelector(selector);
  if (!part || !next) return;
  written.set(selector, next.innerHTML);
  const open = new Map([...part.querySelectorAll('details[open]')].map((d) => [d.dataset.id, d.querySelector('ul')?.scrollTop]));
  const scrolled = [part, ...part.querySelectorAll('.scroll')].map((el) => el.scrollLeft);
  // The same element in the new part: of the same row, with the same address and data attributes.
  const key = (el) => [el.tagName, el.getAttribute('href'), el.closest('[data-id]')?.dataset.id, JSON.stringify(el.dataset)].join(' ');
  const focused = part.contains(document.activeElement) ? document.activeElement : null;

  const edited = part.querySelectorAll('form[data-edited]');
  part.replaceChildren(...next.childNodes);
  // What was chosen and typed in a form but not sent yet.
  for (const was of edited) {
    const form = part.querySelector(`[data-id="${CSS.escape(was.closest('[data-id]').dataset.id)}"] form`);
    if (!form) continue;
    form.dataset.edited = '';
    for (const el of was.querySelectorAll('[data-field]')) form.elements[el.name].value = el.value;
  }

  for (const d of part.querySelectorAll('details')) {
    if (!open.has(d.dataset.id)) continue;
    d.open = true;
    if (open.get(d.dataset.id)) d.querySelector('ul').scrollTop = open.get(d.dataset.id);
  }
  part.dispatchEvent(new Event('swapped'));
  [part, ...part.querySelectorAll('.scroll')].forEach((el, i) => { if (scrolled[i]) el.scrollLeft = scrolled[i]; });
  if (focused) [...part.querySelectorAll(focused.tagName)].find((el) => key(el) === key(focused))?.focus({ preventScroll: true });
}

// update fetches the page again and shows what changed. done is set once a fetch under Menus is
// over: its parts are then replaced in any case, as their buttons still say it is on.
async function update(done = false) {
  const number = ++updates;
  const response = await fetch(`/admin${logLines && `?logs=${logLines}`}`, { cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) throw new Error(response.status);
  const arrived = Date.now();
  const page = new DOMParser().parseFromString(await response.text(), 'text/html');
  if (!page.getElementById('live-status')) throw new Error('not the admin page');
  setClock(page, arrived);
  for (const selector of LIVE) {
    if (answered.get(selector) > number) continue; // a later update was faster
    const manage = MANAGE.includes(selector);
    if (manage && managing && !done) continue;
    answered.set(selector, number);
    if ((manage && done) || page.querySelector(selector)?.innerHTML !== written.get(selector)) swap(selector, page);
  }
}

// showMoreLogs makes "Show more" below the warnings and errors work: it fetches the page with more
// of them, and so do the updates after it. note is the line at the top that says when something
// went wrong.
function showMoreLogs(note) {
  let loading = false; // the button isn't disabled meanwhile: it would lose the focus
  document.getElementById('live-logs').addEventListener('click', async (e) => {
    const button = e.target.closest('.more-logs button');
    if (!button || loading) return;
    const before = logLines;
    logLines = button.value;
    loading = true;
    try {
      await update();
      note.textContent = '';
    } catch {
      logLines = before;
      note.textContent = 'No more warnings loaded, as the server did not answer: reload the page';
    } finally {
      loading = false;
    }
  });
}

// The clock shows the server's time, whatever this device's says: ahead is by how many
// milliseconds the server's is ahead, measured anew with every update.
let ahead = 0;
function setClock(page, arrived) {
  ahead = Number(page.getElementById('clock').dataset.now) - arrived;
}
function runClock() {
  const clock = document.getElementById('clock');
  const tick = () => {
    const now = Date.now() + ahead;
    clock.textContent = clockText.format(now);
    setTimeout(tick, 1000 - (now % 1000));
  };
  tick();
}
