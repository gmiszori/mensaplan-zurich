// ---- what each chart shows ----

// Sums, highest values and averages over a range of slots, ignoring missing ones (null). All
// return null when every slot in the range is missing.
const sum = (key) => (d, s, e) => {
  let t = null;
  for (let i = s; i < e; i++) if (d[key][i] != null) t += d[key][i];
  return t;
};
const highest = (key) => (d, s, e) => {
  let t = null;
  for (let i = s; i < e; i++) if (d[key][i] != null && (t == null || d[key][i] > t)) t = d[key][i];
  return t;
};
const average = (key) => (d, s, e) => {
  let t = 0;
  let n = 0;
  for (let i = s; i < e; i++) if (d[key][i] != null) { t += d[key][i]; n++; }
  return n ? t / n : null;
};
// p95 adds up the page-time histograms of the range and returns the upper bound of the bucket
// the 95th percentile falls in (percentile in format.go). Slower than the last bound counts as
// twice that bound. Null without page requests.
const p95 = (d, s, e) => {
  const h = new Array(d.bounds.length + 1).fill(0);
  let n = 0;
  for (let i = s; i < e; i++) {
    if (!d.page[i]) continue;
    d.page[i].forEach((c, j) => { h[j] += c; n += c; });
  }
  if (!n) return null;
  const need = Math.ceil(n * 0.95);
  let seen = 0;
  for (let j = 0; j < h.length; j++) {
    seen += h[j];
    if (seen >= need) return j < d.bounds.length ? d.bounds[j] : 2 * d.bounds[d.bounds.length - 1];
  }
  return null;
};

// stats.BaseBits: the zero bits of the usual puzzle, 1× its work.
const PUZZLE_BASE_BITS = 21;

const CHARTS = {
  requests: { kind: 'bars', value: sum('requests'), format: count, min: 10 },
  errors: { kind: 'bars', value: sum('errors'), format: count, min: 2, className: 'critical' },
  page: { kind: 'line', value: p95, format: (v) => `≤ ${ms(v)}`, axis: ms, min: 50 },
  memory: { kind: 'line', value: highest('memory'), format: mib, min: 64 },
  cpu: { kind: 'line', value: average('cpu'), format: pct, min: 0.05 },
  // The usage reports' puzzle: the work it takes, as a multiple of the usual. Zoomed out, the
  // hardest of the minutes.
  puzzle: {
    kind: 'line',
    value: highest('puzzle'),
    format: (v) => `${+v.toFixed(2)}× (${Math.round(Math.log2(v)) + PUZZLE_BASE_BITS} bits)`,
    axis: (v) => `${+v.toFixed(1)}×`,
    min: 4,
  },
  browsers: { kind: 'bars', value: sum('browsers'), format: count, min: 5 },
  usageRequests: { kind: 'bars', value: sum('requests'), format: count, min: 10 },
  firstOpen: { kind: 'bars', value: sum('reports'), format: count, min: 5 },
  // The data directory per day (storageData in data.go): a week shows its largest. Pointed
  // at, what it holds, and the space left on the disk, on the last day measured.
  storage: {
    kind: 'line',
    value: highest('total'),
    format: (v, d, s, e) => {
      let i = e - 1;
      while (i >= s && d.total[i] == null) i--;
      if (i < s) return bytes(v);
      const free = d.free[i] == null ? '' : ` · ${bytes(d.free[i])} free on the disk`;
      return `${bytes(v)}: photos ${bytes(d.photos[i])}, menus ${bytes(d.menus[i])}, archive ${bytes(d.archive[i])}, other ${bytes(d.other[i])}${free}`;
    },
    axis: bytes,
    min: 2 ** 20,
  },
  // Sync chains per day (syncData in data.go): a week shows its highest count.
  syncChains: { kind: 'line', value: highest('chains'), format: count, min: 5 },
  syncOpened: {
    kind: 'bars',
    value: sum('opened'),
    format: (v, d, s, e) => `${count(v)} opened, ${count(sum('created')(d, s, e) ?? 0)} new`,
    axis: count,
    min: 5,
  },
  // The values of one field of the usage reports, each day's bar split by their shares (its data
  // is fieldData's).
  feature: {
    kind: 'stack',
    value: sum('total'),
    format: (v) => `${count(v)} ${v === 1 ? 'report' : 'reports'}`,
    parts: (d, s, e) => d.parts.map((p) => {
      let n = 0;
      for (let i = s; i < e; i++) n += p.counts[i] ?? 0;
      return n;
    }),
  },
};

// fieldData is the reports per day of one field of the usage reports, by its values, from those of
// all fields (featureData in data.go).
function fieldData(f, field) {
  const parts = f.values[field].map((value) => ({ value, counts: f.counts[`${field}=${value}`] }));
  // A day's total is its reports with any of the values: null where nothing was recorded.
  const total = f.reports.map((_, i) => (parts.some((p) => p.counts[i] != null) ? parts.reduce((n, p) => n + (p.counts[i] ?? 0), 0) : null));
  return { start: f.start, total, parts };
}
