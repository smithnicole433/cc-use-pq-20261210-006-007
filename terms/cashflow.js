import { county, policy, product, uses } from './catalog.js';
import { int, month, moveMonth, must, rounded } from './checks.js';

export function application(raw) {
  must(raw && typeof raw === 'object' && !Array.isArray(raw), 'application', '申报信息不完整');
  const base = product(raw.product);
  must(base, 'product', '选择一个已登记方案');
  must(county(raw.county), 'county', '请选择县域');
  must(policy(raw.policy), 'policy', '请选择贴息口径');
  must(Object.hasOwn(uses, raw.use), 'use', '请选择资金用途');
  const opening = month(raw.first);
  must(opening >= '2027-01' && opening <= '2028-12', 'month', '首期月份不在计划区间内');
  const term = int(raw.term, base.minimum, base.maximum, '期数');
  must(base.style !== 'quarterly' || term % 3 === 0, 'term', '季末还本的期限必须为 3 的倍数');
  const amount = int(raw.amount, base.minAmount, base.maxAmount, '借款本金');
  return { product: base.id, county: raw.county, policy: raw.policy, use: raw.use, first: opening, term, amount };
}

function principalPeriods(style, term) {
  if (style === 'balloon') return [term];
  return Array.from({ length: term }, (_, index) => index + 1).filter(n =>
    style !== 'quarterly' || n % 3 === 0);
}

export function cashflow(app) {
  const base = product(app.product);
  const periods = principalPeriods(base.style, app.term);
  const charge = rounded(app.amount, base.arrangement, 10000);
  const installment = Math.floor(app.amount / periods.length);
  let balance = app.amount;
  const months = [];
  for (let at = 1; at <= app.term; at++) {
    const interest = rounded(balance, base.apr, 120000);
    const principal = !periods.includes(at) ? 0 : at === app.term ? balance : installment;
    const opening = balance;
    balance -= principal;
    months.push({ at, month: moveMonth(app.first, at - 1), opening, balance, interest,
      principal, servicing: base.monthly, gross: interest + principal + base.monthly });
  }
  return { app, charge, cashIn: app.amount - charge, months };
}

export function totals(flow) {
  const sums = { principal: 0, interest: 0, servicing: 0, offset: 0, paid: 0 };
  for (const row of flow.months) {
    sums.principal += row.principal;
    sums.interest += row.interest;
    sums.servicing += row.servicing;
    sums.offset += row.offset ?? 0;
    sums.paid += row.gross - (row.offset ?? 0);
  }
  return { ...sums, charge: flow.charge, cashIn: flow.cashIn, cost: sums.paid - flow.cashIn };
}

function presentValue(payment, rate) {
  return payment.reduce((sum, value, index) => sum + value / (1 + rate) ** (index + 1), 0);
}

export function annualCost(flow, net) {
  const payment = flow.months.map(row => row.gross - (net ? row.offset : 0));
  if (payment.reduce((n, value) => n + value, 0) <= flow.cashIn) return 0;
  let low = 0, high = 1;
  for (let step = 0; step < 75; step++) {
    const mid = (low + high) / 2;
    if (presentValue(payment, mid) > flow.cashIn) low = mid;
    else high = mid;
  }
  return Math.round(((1 + high) ** 12 - 1) * 10000);
}
