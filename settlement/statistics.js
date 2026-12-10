import { budget, competingQuotes } from './subsidy.js';
import { directory } from '../terms/catalog.js';
import { must } from '../terms/checks.js';
import { sweep } from '../terms/liquidity.js';

export function projectCash(state, raw) {
  const result = competingQuotes(state, raw);
  must(raw.scenario && typeof raw.scenario === 'object', 'scenario', '请填写模拟现金流条件');
  return { stamps: [result.primary.stamp, result.alternative.stamp],
    cases: sweep(result.primary, result.alternative, raw.scenario) };
}

export function budgetCheck(state) {
  let available = 0;
  let confirmed = 0;
  let reserved = 0;
  let ceiling = 0;
  const counties = [];
  for (const region of directory().counties) {
    const pools = budget(state, region.id);
    counties.push({ id: region.id, title: region.title, pools });
    for (const row of Object.values(pools)) {
      ceiling += row.ceiling;
      available += row.available;
      confirmed += row.confirmed;
      reserved += row.reserved;
    }
  }
  must(ceiling === available + confirmed + reserved, 'storage', '预算汇总未守恒', 500);
  return { available, confirmed, reserved, ceiling, counties };
}
