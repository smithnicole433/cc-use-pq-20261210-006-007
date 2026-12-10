import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openJournal } from '../journal/store.js';
import { chart, details, statement } from '../journal/statement.js';
import { movementExport } from '../journal/exports.js';
import { quote } from '../settlement/subsidy.js';
import { movements } from '../settlement/calendar.js';
import { budgetCheck } from '../settlement/statistics.js';

const timestamp = '2026-12-10T10:00:00.000Z';
const clock = () => new Date(timestamp);
const base = { county: 'brook', product: 'evenly', policy: 'reopen',
  use: 'upgrade', first: '2027-11', term: 12, amount: 12000000 };

function reserve(store, request, options = {}) {
  const preview = options.preview ?? quote(store.snapshot(), { ...base, ...options.app });
  return store.perform('reserve', request, { application: preview.flow.app, stamp: preview.stamp,
    merchant: options.merchant ?? '纸桥门店', operator: '门店经办' });
}

function settle(store, number, status, request) {
  const row = store.snapshot().quotes[number - 1];
  return store.perform('conclude', request, { id: number, certificate: row.certificate,
    status, operator: '复核组', note: '核对后结案' });
}

async function database(t) {
  const dir = await mkdtemp(join(tmpdir(), 'county-journal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'work.db');
}

test('储备、确认和释放在两个年度逐期守恒，原表不会随状态变化', t => {
  const store = openJournal(':memory:', clock);
  t.after(() => store.close());
  const a = reserve(store, 'primary-book');
  const b = reserve(store, 'alternate-book', { app: { product: 'seasonal' } });
  const original = statement(a.result);
  const initial = budgetCheck(store.snapshot());
  assert.equal(initial.reserved, a.result.total.offset + b.result.total.offset);
  assert.equal(initial.confirmed, 0);
  const returned = settle(store, 2, 'cancelled', 'rel-alternate');
  const formal = settle(store, 1, 'confirmed', 'keep-primary');
  const complete = budgetCheck(store.snapshot());
  assert.equal(returned.result.outcome.revision, 3);
  assert.equal(formal.result.outcome.revision, 4);
  assert.equal(complete.reserved, 0);
  assert.equal(complete.confirmed, a.result.total.offset);
  assert.equal(complete.available, initial.available + b.result.total.offset);
  assert.equal(complete.ceiling, complete.available + complete.confirmed);
  assert.equal(statement(formal.result), original);
  assert.equal(formal.result.certificate, a.result.certificate);
  const dist = details(formal.result, '2028');
  assert.deepEqual(dist.years, ['2027', '2028']);
  assert.equal(dist.months.length, 10);
  assert.ok(dist.months.every(row => row.month.startsWith('2028')));
  assert.equal(dist.fiscal[1].offset, dist.months.reduce((sum, row) => sum + row.offset, 0));
  assert.equal(chart(formal.result).periods.length, 12);
  assert.equal(chart(formal.result).peak, '2027-11');
});

test('额度移动使用真实事务顺序，同时间签发的多笔也可分页重建', t => {
  const store = openJournal(':memory:', clock);
  t.after(() => store.close());
  reserve(store, 'first-store', { merchant: '=武侯,"南店"' });
  reserve(store, 'second-store');
  settle(store, 1, 'cancelled', 'release-first');
  settle(store, 2, 'confirmed', 'keep-second');
  const report = movements(store.snapshot(), 'brook', '2027', 0, 4);
  assert.equal(report.total, 4);
  assert.deepEqual(report.rows.map(row => [row.id, row.status]), [
    [1, 'reserved'], [2, 'reserved'], [1, 'cancelled'], [2, 'confirmed'],
  ]);
  assert.deepEqual(report.rows.map(row => row.sequence), [1, 2, 3, 4]);
  assert.equal(report.rows.at(-1).available, report.pools.available);
  assert.equal(report.rows.at(-1).confirmed, report.pools.confirmed);
  assert.equal(report.rows.at(-1).reserved, report.pools.reserved);
  for (const row of report.rows) assert.equal(report.pools.ceiling, row.available + row.reserved + row.confirmed);
  const tail = movements(store.snapshot(), 'brook', '2027', 3, 2);
  assert.deepEqual(tail.rows, report.rows.slice(3));
  assert.equal(tail.total, 4);
  assert.match(movementExport(report), /"'=武侯,""南店"""/);
  assert.match(movementExport(report), /cancelled/);
  assert.throws(() => movements(store.snapshot(), 'field', '2026', 0, 8), { code: 'period' });
});

test('旧预览竞争在写入事务下失效，另县额度计算保持可办理', async t => {
  const path = await database(t);
  const a = openJournal(path, clock);
  const b = openJournal(path, clock);
  t.after(() => { a.close(); b.close(); });
  const old = quote(a.snapshot(), base);
  const remoteCounty = quote(b.snapshot(), { ...base, county: 'field' });
  reserve(a, 'winner-1234', { preview: old });
  assert.throws(() => reserve(b, 'runnerup-1234', { preview: old }), { code: 'stale', status: 409 });
  assert.equal(b.snapshot().revision, 1);
  assert.equal(b.snapshot().quotes.length, 1);
  reserve(b, 'remote-county-1', { preview: remoteCounty });
  assert.equal(a.snapshot().revision, 2);
  assert.equal(a.snapshot().quotes[1].flow.app.county, 'field');
  assert.equal(quote(a.snapshot(), base).pools['2027'].reserved, 38640);
  assert.throws(() => a.perform('conclude', 'same-failure', {
    id: 1, certificate: 'wrong', operator: '核对员', note: '应更新', status: 'confirmed',
  }), { code: 'stale' });
  assert.equal(a.snapshot().quotes[0].status, 'reserved');
  assert.deepEqual(b.snapshot(), a.snapshot());
});

test('跨重启保留受理回执和输入识别，无法重新确认已释放的凭据', async t => {
  const path = await database(t);
  const first = openJournal(path, clock);
  const saved = reserve(first, 'permanent-01');
  const edited = settle(first, 1, 'cancelled', 'cancel-lock');
  first.close();
  const later = openJournal(path, clock);
  t.after(() => later.close());
  assert.deepEqual(reserve(later, 'permanent-01', {
    preview: { flow: { app: base }, stamp: saved.result.stamp },
  }), { ...saved, replayed: true });
  assert.deepEqual(settle(later, 1, 'cancelled', 'cancel-lock'), { ...edited, replayed: true });
  assert.throws(() => reserve(later, 'permanent-01', { merchant: '不同门店',
    preview: { flow: { app: base }, stamp: saved.result.stamp },
  }), { code: 'key' });
  assert.throws(() => settle(later, 1, 'confirmed', 'confirm-after'), { code: 'status' });
  assert.equal(later.snapshot().revision, 2);
  assert.equal(later.snapshot().quotes.length, 1);
});

test('启动时检查证据内容与持久化动作次序，留存故障数据', async t => {
  const path = await database(t);
  const baseStore = openJournal(path, clock);
  reserve(baseStore, 'example-row');
  settle(baseStore, 1, 'confirmed', 'example-confirm');
  const archived = baseStore.snapshot();
  baseStore.close();
  const db = new DatabaseSync(path);
  const change = row => db.prepare('UPDATE ledger SET payload=? WHERE slot=1').run(JSON.stringify(row));
  const bad = structuredClone(archived);
  bad.quotes[0].flow.months[0].net++;
  change(bad);
  assert.throws(() => openJournal(path, clock), { code: 'storage', status: 500 });
  assert.equal(JSON.parse(db.prepare('SELECT payload FROM ledger').get().payload).revision, 2);
  const timing = structuredClone(archived);
  timing.quotes[0].outcome.revision = 1;
  change(timing);
  assert.throws(() => openJournal(path, clock), /确认早于预留/);
  change(archived);
  db.close();
  const restored = openJournal(path, clock);
  try {
    assert.deepEqual(restored.snapshot(), archived);
  } finally {
    restored.close();
  }
});
