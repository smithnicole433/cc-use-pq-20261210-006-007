function select(path) {
  if (path.startsWith('/assets/')) return 'script';
  if (path.startsWith('/api/')) return 'business';
  return null;
}

export function resources(entries, lower, end) {
  const totals = { script: { bytes: 0, transfer: 0, files: [] }, business: { bytes: 0, transfer: 0, files: [] } };
  for (const entry of entries) {
    if (entry.responseEnd <= lower || entry.responseEnd > end) continue;
    const url = new URL(entry.name);
    const key = select(url.pathname);
    if (!key) continue;
    const item = totals[key];
    item.bytes += entry.encodedBodySize;
    item.transfer += entry.transferSize;
    item.files.push({ path: url.pathname, started: Math.round(entry.startTime),
      ended: Math.round(entry.responseEnd), body: entry.encodedBodySize, transfer: entry.transferSize });
  }
  return totals;
}

export function covered(entries, origin) {
  return entries.filter(row => row.url.startsWith(origin + '/assets/')).map(row => ({
    path: new URL(row.url).pathname,
    functions: row.functions.length,
    executed: row.functions.filter(fn => fn.ranges.some(range => range.count > 0)).length,
  })).sort((a, b) => a.path.localeCompare(b.path));
}

export function shiftScore(shifts) {
  let best = 0, total = 0, first = -Infinity, previous = -Infinity;
  for (const item of shifts.filter(row => !row.recent).sort((a, b) => a.time - b.time)) {
    if (item.time - previous > 1000 || item.time - first > 5000) {
      total = 0;
      first = item.time;
    }
    previous = item.time;
    total += item.value;
    best = Math.max(best, total);
  }
  return best;
}

export function initial(split, single) {
  const a = split.phases[0].script.bytes, b = single.phases[0].script.bytes;
  return { split: a, single: b, saved: b - a, percent: b ? Math.round((b - a) / b * 1000) / 10 : 0 };
}

export function locations(phases) {
  const scripts = new Map();
  for (const phase of phases) {
    for (const file of phase.script.files) {
      if (!scripts.has(file.path)) scripts.set(file.path, { first: phase.name, bytes: file.body });
    }
  }
  return [...scripts].map(([path, row]) => ({ path, ...row }));
}
