import assert from 'node:assert/strict';
import test from 'node:test';
import { county, directory } from '../terms/catalog.js';
import { int, label, month, moveMonth, normalized, rounded } from '../terms/checks.js';
import { annualCost, application, cashflow, totals } from '../terms/cashflow.js';
import { normalizeScenario, simulate } from '../terms/liquidity.js';
import { budget, competingQuotes, quote } from '../settlement/subsidy.js';
import { projectCash } from '../settlement/statistics.js';

const empty = () => ({ revision: 0, quotes: [] });
const example = (changes = {}) => ({ county: 'brook', product: 'evenly', policy: 'reopen',
  use: 'upgrade', first: '2027-11', term: 12, amount: 12000000, ...changes });

test('目录冻结县域与产品字段，输入不能引用未知条款', () => {
  const data = directory();
  assert.equal(data.counties.length, 2);
  assert.equal(data.products.length, 3);
  assert.equal(data.policies.length, 2);
  assert.equal(county('brook').annual[2027], 400000);
  assert.ok(Object.isFrozen(county('brook').annual));
  assert.ok(Object.isFrozen(data.policies[0].uses));
  for (const [bad, code] of [
    [{ product: 'missing' }, 'product'],
    [{ county: 'toString' }, 'county'],
    [{ policy: 'unknown' }, 'policy'],
    [{ use: 'constructor' }, 'use'],
    [{ first: '2027-00' }, 'month'],
    [{ first: '2029-01' }, 'month'],
    [{ amount: 1100000.1 }, 'integer'],
    [{ term: 2 }, 'integer'],
    [{ term: 7, product: 'seasonal' }, 'term'],
  ]) {
    assert.throws(() => application(example(bad)), { code });
  }
  assert.deepEqual(application({ ...example(), irrelevant: true }), example());
});

test('月份和整数分四舍五入可处理跨年与分位边界', () => {
  assert.equal(month('2027-01'), '2027-01');
  assert.throws(() => month('2027-1'), { code: 'month' });
  assert.equal(moveMonth('2027-12', 1), '2028-01');
  assert.equal(moveMonth('2027-11', 11), '2028-10');
  assert.equal(rounded(125, 4, 1000), 1);
  assert.equal(rounded(124, 4, 1000), 0);
  assert.equal(rounded(6000001, 75, 10000), 45000);
  assert.equal(int(0, 0, 5, '整数'), 0);
  assert.throws(() => int(NaN, 0, 5), { code: 'integer' });
  assert.equal(label(' e\u0301 ', 30, '名'), 'é');
  assert.throws(() => label('收\t款', 30), { code: 'text' });
  assert.deepEqual(normalized({ y: [{ b: 2, a: 1 }], a: true }), { a: true, y: [{ a: 1, b: 2 }] });
});

test('非整除本金在末期结清，费用独立于实际入手金额', () => {
  const app = application(example({ amount: 12000001 - 4, term: 6 }));
  const base = cashflow(app);
  assert.equal(base.months.length, 6);
  assert.equal(base.months[0].opening, app.amount);
  assert.equal(base.months[0].principal, 1999999);
  assert.equal(base.months.at(-1).principal, 2000002);
  assert.equal(base.months.at(-1).balance, 0);
  assert.equal(base.months[1].opening, base.months[0].balance);
  assert.equal(base.charge, 90000);
  assert.equal(base.cashIn, app.amount - base.charge);
  const sum = totals(base);
  assert.equal(sum.principal, app.amount);
  assert.equal(sum.cost, sum.interest + sum.servicing + sum.charge);
  assert.equal(sum.paid - sum.cashIn, sum.cost);
  assert.equal(sum.offset, 0);
});

test('季末方案利息按真实期初本金，到期还本保留末月峰值', () => {
  const seasonal = cashflow(application(example({ product: 'seasonal', amount: 3600000, term: 6 })));
  assert.deepEqual(seasonal.months.map(row => row.principal), [0, 0, 1800000, 0, 0, 1800000]);
  assert.equal(seasonal.months[1].opening, 3600000);
  assert.equal(seasonal.months[3].opening, 1800000);
  assert.equal(seasonal.months[0].interest, 15750);
  assert.equal(seasonal.months[3].interest, 7875);
  assert.equal(totals(seasonal).servicing, 6 * 2300);
  const bridge = cashflow(application(example({ product: 'bridge', amount: 2000000, term: 3 })));
  assert.deepEqual(bridge.months.map(row => row.principal), [0, 0, 2000000]);
  assert.ok(bridge.months.at(-1).gross > 2000000);
  assert.equal(bridge.months.at(-1).balance, 0);
});

test('贴息只抵利息，按年度分桶且金额与年化相互一致', () => {
  const result = quote(empty(), example());
  const [first, second, third] = result.flow.months;
  assert.equal(first.month, '2027-11');
  assert.equal(first.interest, 48000);
  assert.equal(first.offset, 20160);
  assert.equal(second.month, '2027-12');
  assert.equal(third.month, '2028-01');
  assert.equal(third.offset, 16800);
  assert.equal(result.total.offset, 131040);
  assert.equal(result.total.charge, 90000);
  assert.equal(result.total.cost, result.total.interest + result.total.servicing + result.total.charge - result.total.offset);
  assert.ok(result.annual.gross > result.annual.net);
  assert.equal(result.annual.net, annualCost(result.flow, true));
  assert.equal(result.annual.gross, annualCost(result.flow, false));
  assert.ok(result.flow.months.every(row => row.net === row.gross - row.offset));
});

test('保留额度影响同县选项，另一个财年仍能按自身池子扣抵', () => {
  const state = empty();
  const prior = quote(state, example());
  const monthRows = { app: prior.flow.app, months: [
    { month: '2027-12', offset: 397000 },
    { month: '2028-01', offset: 324000 },
  ] };
  state.quotes.push({ flow: monthRows, status: 'reserved' });
  const after = quote(state, example());
  assert.equal(after.pools['2027'].available, 3000);
  assert.equal(after.pools['2028'].available, 16000);
  assert.equal(after.flow.months[0].offset, 3000);
  assert.equal(after.flow.months[1].offset, 0);
  assert.equal(after.flow.months[2].offset, 16000);
  assert.equal(after.flow.months[0].reason, 'pool');
  assert.equal(after.total.offset, 19000);
  assert.notEqual(after.stamp, prior.stamp);
  assert.equal(budget(state, 'field')['2027'].reserved, 0);
  state.quotes[0].status = 'cancelled';
  assert.equal(quote(state, example()).stamp, prior.stamp);
});

test('资格不符和期限到期分别呈现，不足以把不合规费用算入贴息', () => {
  const bad = quote(empty(), example({ use: 'seasonal' }));
  assert.equal(bad.total.offset, 0);
  assert.ok(bad.flow.months.every(row => row.reason === 'purpose'));
  const expired = quote(empty(), example({ first: '2028-12', policy: 'stock', use: 'seasonal', term: 6 }));
  assert.ok(expired.flow.months[0].offset > 0);
  assert.ok(expired.flow.months.slice(1).every(row => row.reason === 'expired' && row.offset === 0));
  const cap = quote(empty(), example({ first: '2027-01', term: 12 }));
  assert.equal(cap.total.offset, 126000);
  assert.ok(cap.flow.months.some(row => row.reason === 'annual-cap'));
});

test('现金情景保持费用、淡旺季和含贴息假设独立，不改变原测算', () => {
  const raw = { primary: example(), alternative: example({ product: 'seasonal' }),
    scenario: { cash: 0, sales: 4800000, expense: 3500000, lowSales: 3100000, lowMonths: [2, 1] } };
  const first = competingQuotes(empty(), raw);
  const cash = projectCash(empty(), raw);
  assert.deepEqual(cash.stamps, [first.primary.stamp, first.alternative.stamp]);
  const favorable = cash.cases[0].withSubsidy;
  assert.deepEqual(favorable.scenario.lowMonths, [1, 2]);
  assert.equal(favorable.firstGap, '2028-01');
  assert.equal(favorable.months[0].opening, 0);
  assert.equal(favorable.months[2].receipts, 3100000);
  assert.equal(favorable.months[2].low, true);
  assert.equal(favorable.months[3].gap, Math.max(0, -favorable.months[3].balance));
  assert.ok(cash.cases[0].without.reserveNeeded >= favorable.reserveNeeded);
  assert.equal(normalizeScenario(raw.scenario).cash, 0);
  assert.throws(() => normalizeScenario({ ...raw.scenario, lowMonths: [1, 1] }), { code: 'season' });
  assert.throws(() => simulate(first.primary.flow, { ...raw.scenario, expense: -1 }), { code: 'integer' });
  assert.equal(first.difference.cost, first.alternative.total.cost - first.primary.total.cost);
  assert.equal(quote(empty(), raw.primary).stamp, first.primary.stamp);
});
