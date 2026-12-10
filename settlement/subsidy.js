import { createHash } from 'node:crypto';
import { county, policy } from '../terms/catalog.js';
import { normalized, rounded } from '../terms/checks.js';
import { annualCost, application, cashflow, totals } from '../terms/cashflow.js';
import { effectiveMonths, rateAtMonth } from './adjustment.js';

export function digest(payload) {
  return createHash('sha256').update(JSON.stringify(normalized(payload))).digest('hex');
}

export function budget(state, countyId) {
  const depot = county(countyId);
  const sums = Object.entries(depot.annual).map(([year, ceiling]) =>
    [year, { ceiling, reserved: 0, confirmed: 0, available: ceiling }]);
  const pools = Object.fromEntries(sums);
  for (const quote of state.quotes) {
    if (quote.flow.app.county !== countyId || quote.status === 'cancelled') continue;
    const key = quote.status === 'confirmed' ? 'confirmed' : 'reserved';
    const effective = effectiveMonths(quote, state);
    for (const row of quote.flow.months) {
      const slot = pools[row.month.slice(0, 4)];
      if (slot) {
        const offset = effective.get(row.month)?.offset ?? row.offset;
        slot[key] += offset;
        slot.available -= offset;
      }
    }
  }
  return pools;
}

function subsidy(flow, funds, state) {
  const rule = policy(flow.app.policy);
  const used = {};
  const accepted = rule.uses.includes(flow.app.use) && flow.app.term >= rule.minTerm;
  return flow.months.map(line => {
    const year = line.month.slice(0, 4);
    const current = used[year] ?? 0;
    const available = (funds[year]?.available ?? 0) - current;
    const rate = state ? rateAtMonth(state, flow.app, line.month) : rule.monthlyRate;
    const potential = rounded(line.interest, rate, 10000);
    const eligible = accepted && line.month <= rule.end;
    const cap = Math.min(potential, rule.monthlyCap, rule.annualCap - current);
    const offset = eligible ? Math.max(0, Math.min(cap, available)) : 0;
    const reason = !accepted ? 'purpose' : !eligible ? 'expired' : !cap ? 'annual-cap' :
      offset < cap ? 'pool' : 'applied';
    used[year] = current + offset;
    return { ...line, offset, net: line.gross - offset, reason };
  });
}

export function quote(state, raw) {
  const app = application(raw);
  const flow = cashflow(app);
  const pools = budget(state, app.county);
  flow.months = subsidy(flow, pools, state);
  const total = totals(flow);
  const annual = { gross: annualCost(flow, false), net: annualCost(flow, true) };
  return { flow, total, annual, pools, stamp: digest({ flow, total, annual, pools }) };
}

export function competingQuotes(state, raw) {
  const primary = quote(state, raw.primary);
  const alternative = quote(state, raw.alternative);
  return { primary, alternative, difference: {
    cost: alternative.total.cost - primary.total.cost,
    netAnnual: alternative.annual.net - primary.annual.net,
    peak: Math.max(...alternative.flow.months.map(row => row.net)) -
      Math.max(...primary.flow.months.map(row => row.net)),
  } };
}
