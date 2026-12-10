import { int, must } from './checks.js';

export function normalizeScenario(shock = {}) {
  const cash = int(shock.cash, 0, 200000000, '备用现金');
  const sales = int(shock.sales, 0, 200000000, '常月营业回款');
  const expense = int(shock.expense, 0, 200000000, '常月经营支出');
  must(Array.isArray(shock.lowMonths) && shock.lowMonths.length <= 12 &&
    new Set(shock.lowMonths).size === shock.lowMonths.length, 'season', '淡季月份不能重复');
  return { cash, sales, expense,
    lowMonths: shock.lowMonths.map(part => int(part, 1, 12, '淡季月份')).sort((a, b) => a - b),
    lowSales: int(shock.lowSales, 0, 200000000, '淡季回款') };
}

export function simulate(flow, input, options = { useSubsidy: true }) {
  const scenario = normalizeScenario(input);
  let cash = scenario.cash;
  let floor = cash;
  let firstGap = null;
  const months = flow.months.map(row => {
    const month = Number(row.month.slice(5));
    const low = scenario.lowMonths.includes(month);
    const receipts = low ? scenario.lowSales : scenario.sales;
    const loanOut = options.useSubsidy ? row.net : row.gross;
    const opening = cash;
    cash += receipts - scenario.expense - loanOut;
    floor = Math.min(floor, cash);
    if (cash < 0 && firstGap === null) firstGap = row.month;
    return { month: row.month, low, opening, receipts, expense: scenario.expense,
      interest: row.interest, loanOut, balance: cash, gap: Math.max(0, -cash) };
  });
  return { scenario, months, firstGap, reserveNeeded: Math.max(-floor, 0), balance: cash };
}

export function sweep(first, second, input) {
  return [first, second].map(({ flow, total }) => {
    const withSubsidy = simulate(flow, input);
    const without = simulate(flow, input, { useSubsidy: false });
    return { withSubsidy, without, total: total.cost };
  });
}
