import { policy } from '../terms/catalog.js';
import { rounded } from '../terms/checks.js';
import { annualCost, application, cashflow, totals } from '../terms/cashflow.js';
import { digest } from './digest.js';
import { budget, ruleForMonth } from './adjustment.js';

// 向后兼容：既有模块仍可从补贴模块取年度池，实现已移至调整模块。
export { budget };

function subsidy(state, flow, funds) {
  const rule = policy(flow.app.policy);
  const used = {};
  const accepted = rule.uses.includes(flow.app.use) && flow.app.term >= rule.minTerm;
  return flow.months.map(line => {
    const year = line.month.slice(0, 4);
    const current = used[year] ?? 0;
    const active = ruleForMonth(state, flow.app, line.month);
    const available = (funds[year]?.available ?? 0) - current;
    const potential = rounded(line.interest, active.monthlyRate, 10000);
    const eligible = accepted && line.month <= rule.end;
    const cap = Math.min(potential, active.monthlyCap, active.annualCap - current);
    const offset = eligible ? Math.max(0, Math.min(cap, available)) : 0;
    const reason = !accepted ? 'purpose' : !eligible ? 'expired' : !cap ? 'annual-cap' :
      offset < cap ? 'pool' : 'applied';
    used[year] = current + offset;
    return { ...line, offset, net: line.gross - offset, reason,
      basis: active === rule ? 'issued' : 'adjusted' };
  });
}

export function quote(state, raw) {
  const app = application(raw);
  const flow = cashflow(app);
  const pools = budget(state, app.county);
  flow.months = subsidy(state, flow, pools);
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
