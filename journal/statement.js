import { csv } from './exports.js';
import { losses } from '../settlement/calendar.js';
import { verifyDecision } from '../settlement/decisions.js';
import { effectiveMonths, publishedAdjustment } from '../settlement/adjustment.js';
import { policy } from '../terms/catalog.js';

function header(row) {
  return { id: row.id, at: row.at, merchant: row.merchant, certificate: row.certificate,
    operator: row.operator, status: row.status, outcome: row.outcome, app: row.flow.app, annual: row.annual, total: row.total };
}

function fiscal(flow) {
  const grouped = new Map();
  for (const item of flow.months) {
    const year = item.month.slice(0, 4);
    if (!grouped.has(year)) {
      grouped.set(year, { year, periods: 0, principal: 0, interest: 0, service: 0, offset: 0, net: 0 });
    }
    const result = grouped.get(year);
    result.periods++;
    result.principal += item.principal;
    result.interest += item.interest;
    result.service += item.servicing;
    result.offset += item.offset;
    result.net += item.net;
  }
  return [...grouped.values()];
}

function overlays(row, state) {
  if (!state) return [];
  const years = [...new Set(row.flow.months.map(line => line.month.slice(0, 4)))];
  const seen = new Set();
  const result = [];
  for (const year of years) {
    const adj = publishedAdjustment(state, row.flow.app, year);
    if (!adj || seen.has(adj.id)) continue;
    seen.add(adj.id);
    result.push({ id: adj.id, county: adj.county, year: adj.year, policy: adj.policy,
      policyTitle: policy(adj.policy).title, use: adj.use, effective: adj.effective,
      rate: adj.rate, oldRate: policy(adj.policy).monthlyRate,
      publishedAt: adj.publishedAt, publishedBy: adj.publishedBy, note: adj.note });
  }
  return result;
}

export function details(row, year, state = null) {
  verifyDecision(row);
  const rows = row.flow.months;
  const plans = [...new Set(rows.map(line => line.month.slice(0, 4)))];
  const effective = state ? effectiveMonths(row, state) : new Map();
  const pick = line => {
    const live = effective.get(line.month);
    const effectiveOffset = live?.offset ?? line.offset;
    return { ...line, offset: line.offset,
      effectiveOffset,
      effectiveNet: line.gross - effectiveOffset,
      settled: live?.settled ?? false,
      adjusted: live?.adjusted ?? false,
      ...(live?.settledAt ? { settledAt: live.settledAt } : {}) };
  };
  const scoped = year ? rows.filter(line => line.month.startsWith(year + '-')) : rows;
  return {
    ...header(row),
    years: plans,
    fiscal: fiscal(row.flow),
    reasons: losses(row.flow),
    overlays: overlays(row, state),
    deductions: Object.entries(row.deductions ?? {}).map(([month, item]) =>
      ({ month, at: item.at, operator: item.operator, offset: item.offset }))
      .sort((a, b) => a.month.localeCompare(b.month)),
    months: scoped.map(pick),
  };
}

export function chart(row) {
  verifyDecision(row);
  const months = row.flow.months;
  const peak = months.reduce((best, month) => best.net < month.net ? month : best, months[0]);
  return {
    id: row.id, status: row.status, peak: peak.month, cashIn: row.total.cashIn,
    periods: months.map(({ month, gross, offset, net }) => ({ month, gross, offset, net })),
  };
}

export function statement(row) {
  verifyDecision(row);
  const cols = ['编号', '门店', '签发时间 UTC', '月份', '期初本金分', '归还本金分', '利息分',
    '服务费分', '贴息分', '净还款分', '期末本金分', '首期前费用分', '凭据'];
  const data = row.flow.months.map(line => [
    row.id, row.merchant, row.at, line.month, line.opening, line.principal, line.interest,
    line.servicing, line.offset, line.net, line.balance, line.at === 1 ? row.flow.charge : '', row.certificate,
  ]);
  return csv(cols, data);
}
