// ---- the refreshes ----

// The kept refreshes (refreshData in refreshes.go) are drawn as rows of blocks, one for each,
// oldest first: under Menus by day, and for each source how it did in them; the last days on the
// overview too. A block is green, or, taller, orange or red. Pointing at one shows what the refresh
// did, and marks it with dashes in every row; a click keeps it shown, marked with a line, until it
// is clicked again (showRefreshes).

const RESULTS = { '+': 'good', '-': 'warning', x: 'critical', '.': 'none' };
// worst is the class for several results.
const worst = (results) => RESULTS[['x', '-', '+'].find((r) => results.includes(r)) || '.'];
// resultOf is how a refresh went as a whole.
const resultOf = (run) => (run.failed ? 'critical' : worst(run.results));
const HISTORY_BLOCKS = 60; // for each source; as many as fit are seen, the newest first

// problems counts what didn't go well in some refreshes, most often first: "Rämi 59 · lunch failed 2×".
function problems(parts, runs) {
  const counts = new Map();
  const add = (what) => counts.set(what, (counts.get(what) || 0) + 1);
  for (const run of runs) {
    if (run.error) add('FOOD2050 failed');
    [...run.results].forEach((r, i) => {
      if (r === 'x') add(`${parts[i].name} failed`);
      if (r === '-') add(`${parts[i].name} ${i === 1 ? 'not read' : 'empty'}`); // part 1 is the portions' weights
    });
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([what, n]) => `${what} ${n}×`);
}

// wrongIn says what didn't go well in one refresh, at most three things, or "ok".
function wrongIn(parts, run) {
  const wrong = problems(parts, [run]).map((text) => text.replace(/ 1×$/, ''));
  return wrong.length > 3 ? `${wrong.slice(0, 3).join(', ')} and ${wrong.length - 3} more` : wrong.join(', ') || 'ok';
}

function showRefreshes() {
  const detail = document.getElementById('refresh-detail');
  const steps = [...document.querySelectorAll('.refresh-steps button')]; // to the refresh before and after
  const targets = document.getElementById('live-fetch'); // replaced by swap
  // The rows by day, and how many days each shows.
  const lists = [[document.getElementById('latest-refreshes'), 3], [document.getElementById('refresh-days'), Infinity]];
  let data = null;
  let chosen = null; // the time of the refresh kept shown by a click, or null for the latest
  let pointed = null; // the time of the one pointed at, or null
  const tip = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'cell-tip', hidden: true }));

  // put replaces an element's contents, if they changed, and keeps the focus on the same block.
  const drawn = new Map();
  const put = (el, html) => {
    if (drawn.get(el) === html) return;
    drawn.set(el, html);
    const at = el.contains(document.activeElement) ? document.activeElement.dataset.at : null;
    el.innerHTML = html;
    if (at) el.querySelector(`button[data-at="${at}"]`)?.focus({ preventScroll: true });
  };

  function drawDays() {
    const days = new Map();
    for (const run of data.runs) {
      const p = local(run.at);
      const day = dayText(p);
      if (!days.has(day)) days.set(day, []);
      days.get(day).push({ run, time: timeText(p) });
    }
    for (const [root, n] of lists) {
      const shown = [...days].slice(-n).reverse(); // newest day first
      put(root, shown.map(([day, runs]) => {
        const blocks = runs.map(({ run, time }, i) => {
          const label = `${time}: ${wrongIn(data.parts, run)}`;
          return `<button type="button" class="cell ${resultOf(run)}" data-at="${run.at}" tabindex="${i === runs.length - 1 ? 0 : -1}" aria-label="${esc(label)}"></button>`;
        }).join('');
        const wrong = problems(data.parts, runs.map(({ run }) => run));
        const text = wrong.length ? wrong.slice(0, 2).join(', ') + (wrong.length > 2 ? ` and ${wrong.length - 2} more` : '') : `${runs.length} ok`;
        return `<div class="run-day"><span class="run-date">${esc(day)}</span><div class="cells" role="group" aria-label="Refreshes on ${esc(day)}">${blocks}</div><span class="run-text muted">${esc(text)}</span></div>`;
      }).join('') || '<p class="empty">No refresh recorded yet.</p>');
    }
  }

  function drawTargets() {
    for (const root of targets.querySelectorAll('[data-history]')) {
      const own = data.parts.flatMap((part, i) => (part.source === root.dataset.history ? [i] : []));
      const results = data.runs.flatMap((run) => {
        const all = own.map((i) => run.results[i]);
        if (run.error && root.dataset.history !== 'eth') all.push('x');
        return all.every((r) => r === '.') ? [] : [{ at: run.at, result: worst(all) }]; // not in this refresh
      });
      root.innerHTML = results.slice(-HISTORY_BLOCKS).map(({ at, result }) => `<i class="cell ${result}" data-at="${at}"></i>`).join('');
      const n = (result) => results.filter((r) => r.result === result).length;
      const recent = [n('critical') && `${n('critical')}× failed`, n('warning') && `${n('warning')}× ${root.dataset.history === 'eth' ? 'without weights' : 'empty'}`].filter(Boolean).join(', ');
      const row = root.closest('.target');
      row.querySelector('.recent').textContent = recent ? `· ${recent} in 7 days` : '';
      row.classList.toggle('steady', !recent);
    }
  }

  // placeOf is the place of the refresh at a time, or else of the latest.
  const placeOf = (at) => {
    const i = data.runs.findIndex((r) => r.at === at);
    return i < 0 ? data.runs.length - 1 : i;
  };

  // The details are those of the refresh pointed at, else of the one chosen, else of the latest.
  function drawDetail() {
    const kept = data.runs[placeOf(chosen)];
    const run = data.runs[placeOf(pointed ?? chosen)];
    // The one kept is marked among the days, and once one was chosen, also in the sources' rows.
    for (const cell of document.querySelectorAll('.run-day .cell, #live-fetch .cell')) {
      const at = Number(cell.dataset.at);
      const on = at === kept?.at;
      cell.classList.toggle('on', on && (chosen !== null || (pointed === null && cell.closest('#refresh-days') !== null)));
      cell.classList.toggle('pointed', at === pointed && !(on && chosen !== null));
      if (cell.tagName === 'BUTTON') cell.setAttribute('aria-pressed', String(on));
    }
    const place = placeOf(chosen);
    for (const b of steps) b.disabled = !data.runs[place + Number(b.dataset.step)];
    if (!run) {
      put(detail, '');
      return;
    }
    const p = local(run.at);
    const line = (status, name, text) => `<li><span class="status ${status}">${esc(name)}</span> <span class="muted">${esc(text)}</span></li>`;
    let ok = 0;
    let none = 0;
    const lines = run.error ? [line('closed', 'FOOD2050', `failed: ${run.error}`)] : [];
    [...run.results].forEach((r, i) => {
      const text = run.texts?.[i] || '';
      if (r === 'x') lines.push(line('closed', data.parts[i].name, `failed: ${text}`));
      else if (r === '-') lines.push(line('warn', data.parts[i].name, text));
      else if (r === '.') none++;
      else {
        ok++;
        if (text) lines.push(line('open', data.parts[i].name, text));
      }
    });
    if (ok) lines.push(line('open', `${ok} ${ok === 1 ? 'part' : 'parts'} ok`, none ? `${none} not in this refresh` : ''));
    const why = run.manual ? 'started here' : run.photo ? 'started by itself: a canteen deleted a photo' : '';
    put(detail, `<h3>${esc(`${dayText(p)} ${timeText(p)}`)} <small>${run === data.runs.at(-1) ? 'latest, ' : ''}took ${esc(run.took)}${why ? `, ${why}` : ''}${run.at === chosen ? ' · kept shown' : ''}</small></h3>`
      + `<ul class="run-parts">${lines.join('')}</ul>`
      + `<p class="muted">Dishes' details: ${count(run.read)} read, ${count(run.cached)} from the cache, ${count(run.detailFailed)} failed</p>`);
  }

  const draw = () => {
    if (!data) return;
    drawDays();
    drawTargets();
    drawDetail();
  };
  targets.addEventListener('swapped', draw);
  for (const b of steps) {
    b.addEventListener('click', () => {
      const i = placeOf(chosen) + Number(b.dataset.step);
      if (!data?.runs[i]) return;
      chosen = i === data.runs.length - 1 ? null : data.runs[i].at; // back at the latest, it goes on with new ones
      drawDetail();
    });
  }

  // showTip says beside a block what its refresh did: in a source's row, only for that source.
  // Among the days under Menus there is no need, as the details are right below.
  function showTip(cell) {
    const run = cell && !cell.closest('#refresh-days') && data.runs.find((r) => r.at === pointed);
    tip.hidden = !run;
    if (!run) return;
    const source = cell.closest('[data-history]')?.dataset.history;
    const results = data.parts.flatMap((part, i) => {
      const r = run.results[i];
      if (source ? part.source !== source || r === '.' : r !== 'x' && r !== '-') return [];
      const what = source && source !== 'eth' ? part.name.split(' · ').pop() : part.name;
      return [`<li><span class="status ${{ x: 'closed', '-': 'warn', '+': 'open' }[r]}">${esc(what)}</span> ${esc(r === '+' ? run.texts?.[i] || 'ok' : `${r === 'x' ? 'failed: ' : ''}${run.texts?.[i] || ''}`)}</li>`];
    });
    if (run.error && source !== 'eth') results.unshift(`<li><span class="status closed">FOOD2050</span> failed: ${esc(run.error)}</li>`);
    const p = local(run.at);
    const more = results.length > 5 ? `<li class="muted">and ${results.length - 5} more</li>` : '';
    tip.innerHTML = `<b>${esc(`${dayText(p)} ${timeText(p)}`)}</b> <span class="muted">took ${esc(run.took)}</span><ul>${results.slice(0, 5).join('') || '<li><span class="status open">all ok</span></li>'}${more}</ul>`;
    // Above the block, or below it where there is no room; never out of the window.
    const at = cell.getBoundingClientRect();
    const { width, height } = tip.getBoundingClientRect();
    const above = at.top - height - 10;
    tip.style.left = `${Math.max(8, Math.min(at.left + at.width / 2 - width / 2, document.documentElement.clientWidth - width - 8))}px`;
    tip.style.top = `${above > document.querySelector('.topbar').getBoundingClientRect().bottom ? above : at.bottom + 10}px`;
  }

  // Only a mouse points: a finger's tap is a click.
  let touched = false;
  document.addEventListener('pointerdown', (e) => { touched = e.pointerType === 'touch'; }, true);
  const point = (cell) => {
    const at = cell ? Number(cell.dataset.at) : null;
    if (at !== pointed) {
      // The details keep their height for now: a page that gets shorter, scrolled to its end, would
      // move the blocks away from under the pointer.
      if (pointed === null) detail.style.minHeight = '';
      detail.style.minHeight = `${Math.max(parseFloat(detail.style.minHeight) || 0, detail.offsetHeight)}px`;
      pointed = at;
      drawDetail();
    }
    showTip(cell);
  };
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch' || !data) return;
    const cell = e.target.closest('.cell[data-at]');
    if (cell || pointed !== null) point(cell);
  });
  document.documentElement.addEventListener('pointerleave', () => { if (pointed !== null) point(null); });
  window.addEventListener('scroll', () => { tip.hidden = true; }, { passive: true });

  document.addEventListener('click', (e) => {
    const cell = e.target.closest('.cell[data-at]');
    if (!cell || !data) return;
    const at = Number(cell.dataset.at);
    // From the overview, or with a finger from a source's row: to the details.
    const lead = cell.closest('#overview') || (touched && !cell.closest('#refresh-days'));
    chosen = chosen === at && !lead ? null : at;
    drawDetail();
    if (!lead) return;
    point(null);
    if (location.hash === '#h-refresh') document.getElementById('h-refresh').scrollIntoView({ block: 'start' });
    else location.hash = '#h-refresh';
  });
  // In a row of buttons, one can be tabbed to; the arrow keys move on from it.
  document.addEventListener('keydown', (e) => {
    const cell = e.target.closest?.('button.cell');
    const next = cell && { ArrowRight: cell.nextElementSibling, ArrowLeft: cell.previousElementSibling }[e.key];
    if (!next) return;
    e.preventDefault();
    next.focus();
  });
  document.addEventListener('focusin', (e) => {
    if (!e.target.matches('button.cell')) return;
    for (const cell of e.target.parentElement.children) cell.tabIndex = cell === e.target ? 0 : -1;
  });
  return (d) => {
    data = d.refreshes;
    draw();
  };
}
