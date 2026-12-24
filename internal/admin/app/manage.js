// manage makes the buttons under Menus work: a click starts the fetch on the server, and once
// nothing is running any more, the parts of the page that show its results are replaced. It
// returns a function that looks whether a refresh is running, however it started.
// loadCharts loads the charts' data again, for the rows of refreshes.
function manage(loadCharts) {
  const root = document.getElementById('menus');
  const status = root.querySelector('.manage-status');
  let asked = null; // the button clicked last: { what, target, name }
  let watching = false;

  const setBusy = (state) => {
    for (const b of root.querySelectorAll('button[data-do]')) b.disabled = state[b.dataset.do] || 'off' in b.dataset;
  };
  // outcome says how what was asked for went, from the page's new contents.
  const outcome = (asked) => {
    if (!asked) return '';
    const left = root.querySelectorAll(asked.what === 'photos' ? '[data-photo]' : '[data-failed]');
    const row = [...root.querySelectorAll('[data-row]')].find((r) => asked.what === 'refresh' && r.dataset.row === asked.target);
    if (row) return `${asked.name}: ${row.querySelector('.result').textContent}`;
    return left.length ? `Done: ${left.length} still failing` : 'Done: nothing is failing';
  };
  // watch waits until nothing is running, then shows the results.
  async function watch() {
    if (watching) return;
    watching = true;
    managing = true;
    try {
      let waited = false;
      for (;;) {
        const response = await fetch('/admin/manage.json', { cache: 'no-store', credentials: 'same-origin' });
        if (!response.ok) throw new Error(response.status);
        const state = await response.json();
        setBusy(state);
        if (!state.refresh && !state.photos) break;
        waited = true;
        status.textContent = asked ? `Fetching ${asked.name}…` : 'A refresh is running…';
        await new Promise((resolve) => setTimeout(resolve, 700));
      }
      const done = asked;
      if (!waited && !done) return;
      await Promise.all([update(true), loadCharts()]);
      status.textContent = outcome(done);
      if (done && document.activeElement === document.body) {
        [...root.querySelectorAll('button[data-do]')].find((b) => b.dataset.do === done.what && b.dataset.target === done.target)?.focus({ preventScroll: true });
      }
      if (asked === done) asked = null;
    } catch {
      status.textContent = 'The server did not answer: reload the page';
      asked = null;
    } finally {
      watching = false;
      managing = false;
    }
    if (asked) watch(); // clicked while the results came in
  }

  root.addEventListener('click', async (e) => {
    const button = e.target.closest('button[data-do]');
    if (!button || button.disabled) return;
    const { do: what, target, name } = button.dataset;
    const text = button.textContent;
    managing = true;
    setBusy({ [what]: true });
    button.textContent = 'Fetching…';
    try {
      const response = await fetch(`/admin/${what}`, { method: 'POST', body: new URLSearchParams({ target }), credentials: 'same-origin' });
      // 409: something else is running already, or what was failing isn't any more. 429: too
      // many fetches in a short time.
      if (!response.ok && response.status !== 409 && response.status !== 429) throw new Error(response.status);
      asked = response.ok ? { what, target, name } : null;
      if (!response.ok) button.textContent = text;
      status.textContent = response.ok ? `Fetching ${name}…` : `Not started: ${(await response.text()).trim()}`;
    } catch {
      button.textContent = text;
      status.textContent = 'The server did not answer: reload the page';
      setBusy({});
      managing = watching;
      return;
    }
    watch();
  });
  watch(); // a refresh may be running already
  return watch;
}

// acknowledge makes the buttons at the top of the overview and above the list of warnings and
// errors work: those up to when the page was made count as seen, and the empty menu pages it names
// as known, so all is fine again unless something fails right now. note is the line at the top that
// says when something went wrong.
function acknowledge(note) {
  document.addEventListener('click', async (e) => {
    const button = e.target.closest('button[data-do="ack"]');
    if (!button || button.disabled) return;
    button.disabled = true;
    try {
      const { until: target, empty } = document.querySelector('#live-status .attention').dataset;
      const response = await fetch('/admin/ack', { method: 'POST', body: new URLSearchParams({ target, empty }), credentials: 'same-origin' });
      if (!response.ok) throw new Error(response.status);
      await update();
      note.textContent = '';
    } catch {
      button.disabled = false;
      note.textContent = 'Not acknowledged, as the server did not answer: reload the page';
    }
  });
}
