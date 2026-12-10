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
  events.sort((a, b) => a.revision - b.revision);
  let available = opening;
  let confirmed = 0;
  let reserved = 0;
  const rows = events.map(row => {
    if (row.status === 'reserved') {
      available -= row.amount;
      reserved += row.amount;
    } else if (row.status === 'cancelled') {
      available += row.amount;
      reserved -= row.amount;
    } else {
      confirmed += row.amount;
      reserved -= row.amount;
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
