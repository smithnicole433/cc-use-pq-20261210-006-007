import { county } from '../terms/catalog.js';
import { must } from '../terms/checks.js';
import { budget } from './subsidy.js';

function fiscalShare(quote, fiscal) {
  return quote.flow.months.filter(row => row.month.startsWith(fiscal + '-'))
    .reduce((sum, row) => sum + row.offset, 0);
}

export function movements(state, region, year, start, limit) {
  const base = county(region);
  must(base && Object.hasOwn(base.annual, year), 'period', '找不到该县域年度', 404);
  const opening = base.annual[year];
  const relevant = state.quotes.filter(row => row.flow.app.county === region);
  const events = relevant.flatMap(item => {
    const offset = fiscalShare(item, year);
    if (!offset) return [];
    const begin = { id: item.id, at: item.at, revision: item.revision, amount: offset, status: 'reserved', merchant: item.merchant };
    if (!item.outcome) return [begin];
    return [begin, { ...begin, at: item.outcome.at, revision: item.outcome.revision, status: item.outcome.status }];
  });
  for (const adj of state.adjustments ?? []) {
    if (adj.county !== region || adj.year !== year || adj.status !== 'published') continue;
    for (const cert of adj.impact?.certificates ?? []) {
      if (!cert.release) continue;
      events.push({ id: cert.id, at: adj.publishedAt, revision: adj.publishRevision, kind: 1,
        amount: cert.release, status: 'adjusted', merchant: cert.merchant, adjustment: adj.id,
        bucket: cert.status === 'confirmed' ? 'confirmed' : 'reserved', effective: adj.effective });
    }
  }
  events.sort((a, b) => a.revision - b.revision || (a.kind ?? 0) - (b.kind ?? 0));
  let available = opening;
  let confirmed = 0;
  let reserved = 0;
  const corrections = new Map();
  const rows = events.map(row => {
    if (row.status === 'reserved') {
      available -= row.amount;
      reserved += row.amount;
    } else if (row.status === 'cancelled') {
      const cut = corrections.get(row.id) ?? 0;
      available += row.amount - cut;
      reserved -= row.amount - cut;
      corrections.delete(row.id);
    } else if (row.status === 'confirmed') {
      const cut = corrections.get(row.id) ?? 0;
      const moved = row.amount - cut;
      confirmed += moved;
      reserved -= moved;
      corrections.delete(row.id);
    } else if (row.status === 'adjusted') {
      available += row.amount;
      if (row.bucket === 'confirmed') confirmed -= row.amount;
      else {
        reserved -= row.amount;
        corrections.set(row.id, (corrections.get(row.id) ?? 0) + row.amount);
      }
    }
    return { ...row, available, confirmed, reserved };
  });
  return { region, year, title: base.title, total: rows.length, start, limit,
    pools: budget(state, region)[year], rows: rows.slice(start, start + limit).map((row, i) =>
      ({ ...row, sequence: start + i + 1 })) };
}

export function losses(flow) {
  const months = flow.months;
  const reasons = {};
  for (const month of months) {
    const total = reasons[month.reason] ??= { periods: 0, paid: 0, offset: 0 };
    total.periods++;
    total.paid += month.net;
    total.offset += month.offset;
  }
  return Object.entries(reasons).map(([reason, summary]) => ({ reason, ...summary }));
}
