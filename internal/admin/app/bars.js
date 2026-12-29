const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const few = (v) => (v < 10 ? String(+v.toFixed(1)) : count(Math.round(v)));
const dayMonth = (date) => `${date.slice(8)}.${date.slice(5, 7)}.`; // from YYYY-MM-DD
// addDays is the date i days after another, both YYYY-MM-DD.
const addDays = (date, i) => new Date(Date.parse(date) + i * 86400000).toISOString().slice(0, 10);
const weekdayOf = (date) => (new Date(date).getUTCDay() + 6) % 7; // 0 = Monday

// BarChart draws bars that need no zooming: each has a label below it where there is room (tick
// says which may have one), and the one pointed at, or else the one idle names, is read out above.
// A bar:
//
//	{ label, tick, name, value, text, soft, before, average, details }
//
// value is null for no data; soft is drawn grey (a day that isn't over); before are earlier values,
// drawn as grey bars to the left of its own; average is a line across them; text is what the
// readout says, by default the value; details are listed below the chart, where it has a list.
//
// A click on the chart follows the link "More" of its panel, if it has one, to the bigger version.
class BarChart {
  constructor(root, { label, numbers = false }) {
    this.label = label;
    this.numbers = numbers; // each bar has its number above it
    this.plot = root.querySelector('.plot');
    this.readout = root.querySelector('.readout');
    this.list = root.querySelector('.legend');
    this.bars = null;
    this.hover = -1; // the bar pointed at, or -1
    const p = this.plot;
    const point = (e) => {
      if (!this.bars) return;
      const x = e.clientX - p.getBoundingClientRect().left - PAD.l;
      const i = Math.floor((x / (p.clientWidth - PAD.l - PAD.r)) * this.bars.length);
      this.setHover(i >= 0 && i < this.bars.length ? i : -1);
    };
    p.addEventListener('pointerdown', point);
    p.addEventListener('pointermove', point);
    p.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') this.setHover(-1); });
    p.addEventListener('blur', () => this.setHover(-1));
    p.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!step || !this.bars) return;
      e.preventDefault();
      const last = this.bars.length - 1;
      this.setHover(this.hover < 0 ? (step > 0 ? 0 : last) : Math.min(Math.max(this.hover + step, 0), last));
    });
    const more = root.closest('.panel').querySelector('.more');
    if (more) {
      const open = () => {
        this.setHover(-1); // a finger doesn't leave
        more.click();
      };
      p.addEventListener('click', open);
      p.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
    }
    new ResizeObserver(() => this.draw()).observe(p);
  }

  // setBars takes the bars, and which to read out while none is pointed at (-1 for none), with a
  // word before its name ("latest ").
  setBars(bars, idle = -1, idleWord = '') {
    Object.assign(this, { bars, idle, idleWord });
    this.draw();
  }

  setHover(i) {
    if (i === this.hover) return;
    this.hover = i;
    this.draw();
  }

  draw() {
    const w = this.plot.clientWidth;
    const h = this.plot.clientHeight;
    if (!this.bars || !w) return; // no data yet, or in a part that isn't shown
    const { bars } = this;
    const plotW = w - PAD.l - PAD.r;
    const bottom = h - PAD.b;
    const plotH = bottom - PAD.t;
    const column = plotW / bars.length;
    const averages = bars.some((b) => b.average != null);
    // The bars of one label, side by side: together bw wide.
    const side = 1 + Math.max(...bars.map((b) => b.before?.length ?? 0));
    const bw = side > 1 ? Math.min(column * 0.74, 28 * side) : Math.min(averages ? column * 0.62 : column - (column > 5 ? 2 : 1), 44);
    const each = bw / side;
    const gap = side > 1 ? Math.min(each * 0.2, 3) : 0;
    // Room above the highest bar for its number.
    const top = niceMax(bars.flatMap((b) => [...(b.before || []), b.value, b.average]).map((v) => (v ?? 0) * (this.numbers ? 1.1 : 1)), 5);
    const y = (v) => bottom - (v / top) * plotH;

    const summary = bars.map((b) => `${b.name} ${b.text ?? (b.value == null ? 'no data' : few(b.value))}`).join(', ');
    let svg = `<svg xmlns="${SVG_NS}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(`${this.label}: ${summary}`)}">`;
    for (const f of [0, 0.5, 1]) {
      const at = y(f * top).toFixed(1);
      svg += `<line class="${f ? 'grid' : 'axis'}" x1="${PAD.l}" x2="${w - PAD.r}" y1="${at}" y2="${at}"/>`;
      svg += `<text x="${PAD.l - 6}" y="${at}" text-anchor="end" dominant-baseline="middle">${esc(few(f * top))}</text>`;
    }
    svg += `<g${this.hover >= 0 ? ' class="hovering"' : ''}>`;
    bars.forEach((b, i) => {
      const x = PAD.l + (i + 0.5) * column;
      const on = i === this.hover ? ' on' : '';
      const values = [...(b.before || []), b.value];
      values.forEach((v, j) => {
        if (!v) return;
        const bh = Math.max((v / top) * plotH, 1);
        const old = b.soft || j < values.length - 1;
        svg += `<rect class="bar${old ? ' old' : ''}${on}" x="${(x - bw / 2 + j * each + gap / 2).toFixed(1)}" y="${(bottom - bh).toFixed(1)}" width="${(each - gap).toFixed(1)}" height="${bh.toFixed(1)}" rx="${Math.min(2, each / 4).toFixed(1)}"/>`;
      });
      if (b.average != null) {
        // On a ring of the page's colour, to stand out from the bar.
        const at = y(b.average);
        svg += `<rect class="average-ring" x="${(x - bw / 2 - 5).toFixed(1)}" y="${(at - 2.75).toFixed(1)}" width="${(bw + 10).toFixed(1)}" height="5.5"/>`;
        svg += `<rect class="average${on}" x="${(x - bw / 2 - 3).toFixed(1)}" y="${(at - 1.25).toFixed(1)}" width="${(bw + 6).toFixed(1)}" height="2.5"/>`;
      }
      // Above all it may cover; beside others, it ends where its own bar does.
      if (this.numbers && b.value != null) svg += `<text class="value" x="${(side > 1 ? x + bw / 2 : x).toFixed(1)}" y="${(y(Math.max(...values, b.average ?? 0)) - 6).toFixed(1)}" text-anchor="${side > 1 ? 'end' : 'middle'}">${esc(few(b.value))}</text>`;
    });
    svg += '</g>';
    // Labels, as many as fit: the last that may have one always has it.
    let free = Infinity;
    for (let i = bars.length - 1; i >= 0; i--) {
      if (!bars[i].tick) continue;
      const half = bars[i].label.length * 3.1 + 4;
      const x = Math.min(PAD.l + (i + 0.5) * column, w - half + 3);
      if (x + half > free) continue;
      free = x - half;
      svg += `<text x="${x.toFixed(1)}" y="${h - 5}" text-anchor="middle">${esc(bars[i].label)}</text>`;
    }
    if (bars.every((b) => b.value == null && b.average == null)) svg += `<text class="hint" x="${PAD.l + plotW / 2}" y="${PAD.t + plotH / 4 + 4}" text-anchor="middle">No data yet</text>`;
    this.plot.innerHTML = `${svg}</svg>`;

    const i = this.hover < 0 ? this.idle : this.hover;
    const b = bars[i];
    this.readout.innerHTML = b ? `<span class="when">${this.hover < 0 ? this.idleWord : ''}${esc(b.name)}</span>${esc(b.text ?? (b.value == null ? 'no data' : few(b.value)))}` : '';
    if (this.list) this.list.innerHTML = b?.details || '';
  }
}

// weekBars are this week's browsers, Monday to Sunday, up to yesterday, each with the average of
// its weekday (weekdays and week in data.go) and, before it, the same day of the 3 weeks before.
function weekBars(d) {
  const today = addDays(d.features.start, d.features.reports.length - 1);
  const monday = addDays(today, -weekdayOf(today));
  return d.week.map((day, i) => {
    const { average, days } = d.weekdays[i];
    const before = [3, 2, 1].map((weeks) => days.find((past) => past.date === addDays(monday, i - 7 * weeks))?.reports ?? null);
    const value = day.current ? day.reports : null;
    const text = [
      day.current && (value == null ? 'no data' : count(value)),
      average != null && `average ${few(average)}`,
      !day.current && day.reports != null && `last week ${count(day.reports)}`,
    ].filter(Boolean).join(' · ') || 'no data';
    return {
      label: WEEKDAYS[i].slice(0, 3), tick: true, name: `${WEEKDAYS[i]}${day.current ? ` ${dayMonth(day.date)}` : ''}`, value, before, average, text,
      details: days.toReversed().map((past) => `<li>${esc(dayMonth(past.date))}<span class="legend-num">${esc(count(past.reports))}</span></li>`).join(''),
    };
  });
}

// dayBars are the browsers of the last n days, today, which isn't over, in grey.
function dayBars({ start, reports }, n) {
  const from = Math.max(reports.length - n, 0);
  return reports.slice(from).map((value, i) => {
    const date = addDays(start, from + i);
    const today = from + i === reports.length - 1;
    const weekday = weekdayOf(date);
    return { label: dayMonth(date), tick: weekday === 0, name: `${WEEKDAYS[weekday].slice(0, 3)} ${dayMonth(date)}${today ? ', so far' : ''}`, value, soft: today };
  });
}

// halfHourBars are the requests of the last 24 hours, by the clock's half hours.
function halfHourBars(minutes) {
  const n = minutes.requests.length;
  const end = Math.floor((minutes.start / 60 + n - 1) / 30) * 30 + 30 - minutes.start / 60; // the slot the last half hour ends at
  return Array.from({ length: 48 }, (_, i) => {
    const from = end - (48 - i) * 30;
    const a = local(minutes.start + from * 60);
    const b = local(minutes.start + (from + 30) * 60);
    return {
      label: timeText(a), tick: a.minute === '00' && Number(a.hour) % 3 === 0, name: `${dayText(a)} ${timeText(a)}–${timeText(b)}`,
      value: sum('requests')(minutes, Math.max(from, 0), Math.min(from + 30, n)), soft: from + 30 > n,
    };
  });
}

// The tiles' small charts, by data-spark: what led up to the number. Lines, or bars, of which the
// last is the one the number is about.
const hours = (value) => ({ minutes: m }) => {
  const n = m.requests.length;
  return Array.from({ length: 24 }, (_, i) => value(m, n - (24 - i) * 60, n - (23 - i) * 60));
};
const SPARKS = {
  browsers: { values: (d) => d.features.reports.slice(-14) },
  weekday: { values: (d) => Array.from({ length: 8 }, (_, i) => d.features.reports.at(-2 - 7 * (7 - i))) },
  requests: { values: hours(sum('requests')) },
  errors: { values: hours(sum('errors')), className: 'critical' },
  page: { values: hours(p95), line: true },
  memory: { values: hours(highest('memory')), line: true },
};
// refreshSpark is the tile's chart of the last refreshes of everything: a bar as high as the
// refresh took, in the colour of how it went.
function refreshSpark({ runs, parts }) {
  const last = runs.filter((run) => run.all).slice(-40);
  const w = 160;
  const h = 34;
  const column = w / Math.max(last.length, 1);
  const top = Math.max(1, ...last.map((run) => run.seconds));
  const bars = last.map((run, i) => {
    const bh = Math.max((run.seconds / top) * h, 2);
    const p = local(run.at);
    const x = `x="${(i * column).toFixed(2)}" width="${Math.max(column - 1.2, 0.5).toFixed(2)}"`;
    // The whole column can be pointed at, for its title.
    return `<g><title>${esc(`${dayText(p)} ${timeText(p)}: took ${run.took}, ${wrongIn(parts, run)}`)}</title><rect class="hit" ${x} height="${h}"/><rect class="run ${resultOf(run)}" ${x} y="${(h - bh).toFixed(1)}" height="${bh.toFixed(1)}"/></g>`;
  }).join('');
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${bars}</svg>`;
}

function drawSparks(data) {
  for (const root of document.querySelectorAll('[data-spark]')) {
    if (root.dataset.spark === 'refreshes') {
      root.innerHTML = refreshSpark(data.refreshes);
      continue;
    }
    const kind = SPARKS[root.dataset.spark];
    if (!kind) continue;
    const values = kind.values(data);
    const w = 160;
    const h = 34;
    const top = Math.max(1, ...values.map((v) => v ?? 0));
    let svg = '';
    if (kind.line) {
      // Hours without a value (no page loads) are bridged: only the shape matters here.
      const points = values.flatMap((v, i) => (v == null ? [] : [`${((i * w) / (values.length - 1)).toFixed(1)} ${(h - 2 - (v / top) * (h - 6)).toFixed(1)}`]));
      if (points.length > 1) svg = `<path class="line" d="M${points.join('L')}"/>`;
    } else {
      const column = w / values.length;
      svg = values.map((v, i) => {
        const bh = v ? Math.max((v / top) * h, 1.5) : 0;
        return bh ? `<rect class="bar ${kind.className || ''}${i === values.length - 1 ? ' on' : ''}" x="${(i * column).toFixed(1)}" y="${(h - bh).toFixed(1)}" width="${(column - 1.5).toFixed(1)}" height="${bh.toFixed(1)}"/>` : '';
      }).join('');
    }
    root.innerHTML = `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${svg}</svg>`;
  }
}

// showOverview sets up the charts without a timeline, and returns a function that draws them, and
// the tiles' small ones, from the charts' data.
function showOverview() {
  const chart = (id, options) => new BarChart(document.getElementById(id), options);
  const days = chart('days30', { label: 'Browsers per day' });
  const weeks = ['this-week', 'weekdays'].map((id) => chart(id, { label: 'Browsers this week', numbers: true }));
  const requests = chart('requests24', { label: 'Requests per half hour' });
  let shown = null;
  // The tiles are replaced when their numbers change.
  document.getElementById('live-status').addEventListener('swapped', () => { if (shown) drawSparks(shown); });
  return (data) => {
    shown = data;
    drawSparks(data);
    const last30 = dayBars(data.features, 30);
    days.setBars(last30, last30.length - 1);
    const week = weekBars(data);
    const latest = data.week.findLastIndex((d) => d.current && d.reports != null);
    const today = weekdayOf(addDays(data.features.start, data.features.reports.length - 1));
    for (const c of weeks) c.setBars(week, latest < 0 ? today : latest, latest < 0 ? 'today, ' : 'latest ');
    const half = halfHourBars(data.minutes);
    const busiest = half.reduce((best, b, i) => ((b.value ?? 0) > (half[best]?.value ?? 0) ? i : best), -1);
    requests.setBars(half, busiest, 'busiest ');
  };
}
