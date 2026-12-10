import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openJournal } from '../journal/store.js';
import { quote } from '../settlement/subsidy.js';
import { adjustmentView, basisRows, previewAdjustment } from '../settlement/adjustment.js';
import { budgetCheck } from '../settlement/statistics.js';

const timestamp = '2026-12-10T10:00:00.000Z';
let tick = 0;
const clock = () => new Date(Date.parse(timestamp) + tick++ * 1000);
const app = { county: 'brook', product: 'evenly', policy: 'reopen',
  use: 'upgrade', first: '2027-11', term: 12, amount: 12000000 };
const cut = { county: 'brook', policy: 'reopen', effective: '2028-01',
  monthlyRate: 3000, monthlyCap: 21000, annualCap: 126000 };

function reserve(store, key, changes = {}) {
  const preview = quote(store.snapshot(), { ...app, ...changes });
  return store.perform('reserve', key, { application: preview.flow.app, stamp: preview.stamp,
    merchant: changes.merchant ?? '溪桥门店', operator: '许工' });
}

test('调低贴息只改未来期次，已抵扣月份与原签发内容保持不变', t => {
  const store = openJournal(':memory:', clock);
  t.after(() => store.close());
  const held = reserve(store, 'cut-base-001');
  const preview = previewAdjustment(store.snapshot(), cut);
  assert.equal(preview.summary.firstMonth, '2028-01');
  assert.equal(preview.impact.length, 1);
  assert.deepEqual(preview.impact[0].periods.map(row => row.month.slice(0, 4)),
    ['2028', '2028', '2028', '2028', '2028', '2028', '2028', '2028', '2028', '2028']);
  const jan = preview.impact[0].periods.find(row => row.month === '2028-01');
  assert.equal(jan.oldOffset, 16800);
  assert.equal(jan.newOffset, 12000);
  assert.equal(jan.delta, -4800);
  // 2027 年的两个月不在发布范围，保持原签发抵扣。
  const issued = held.result.flow.months.filter(row => row.month < '2028-01');
  assert.deepEqual(issued.map(row => row.month), ['2027-11', '2027-12']);
  assert.ok(issued.every(row => row.offset > 0));
});

test('草稿不影响新申请，发布后新申请按县域用途和生效月分段计息', t => {
  const store = openJournal(':memory:', clock);
  t.after(() => store.close());
  reserve(store, 'cut-base-002');
  const before = quote(store.snapshot(), app);
  assert.equal(before.flow.months.find(row => row.month === '2028-01').offset, 16800);
  const draft = store.perform('adjustment-draft', 'cut-draft-002', { data: cut, operator: '卫工' });
  // 草稿期间新申请仍旧口径。
  assert.equal(quote(store.snapshot(), app).flow.months.find(row => row.month === '2028-01').offset, 16800);
  store.perform('adjustment-publish', 'cut-publish-2',
    { id: draft.result.id, draft: draft.result.draft, operator: '卫工' });
  const after = quote(store.snapshot(), app);
  assert.equal(after.flow.months.find(row => row.month === '2027-11').basis, 'issued');
  assert.equal(after.flow.months.find(row => row.month === '2028-01').basis, 'adjusted');
  assert.equal(after.flow.months.find(row => row.month === '2028-01').offset, 12000);
  // 另一个县域不受影响。
  const other = quote(store.snapshot(), { ...app, county: 'field' });
  assert.equal(other.flow.months.find(row => row.month === '2028-01').basis, 'issued');
});

test('发布把让出的未来额度还给年度池，随后合法申请可使用该额度', t => {
  const store = openJournal(':memory:', clock);
  t.after(() => store.close());
  const held = reserve(store, 'cut-base-003');
  const before = budgetCheck(store.snapshot());
  const draft = store.perform('adjustment-draft', 'cut-draft-003', { data: cut, operator: '卫工' });
  store.perform('adjustment-publish', 'cut-publish-3',
    { id: draft.result.id, draft: draft.result.draft, operator: '卫工' });
  const after = budgetCheck(store.snapshot());
  const released = draft.result.summary.releasedTotal;
  assert.ok(released > 0);
  assert.equal(after.available, before.available + released);
  // 老凭据原签发贴息仍冻结在凭据里，只是未来期次按调整后的差额入账。
  const row = store.snapshot().quotes[0];
  assert.equal(row.total.offset, held.result.total.offset);
  const basis = basisRows(store.snapshot(), row);
  assert.equal(basis.find(line => line.month === '2027-11').adjusted, null);
  assert.equal(basis.find(line => line.month === '2028-01').adjusted.offset, 12000);
  // 新申请能吃到退还的额度：年度池仍守恒。
  reserve(store, 'cut-new-003');
  const again = budgetCheck(store.snapshot());
  assert.equal(again.ceiling, again.available + again.reserved + again.confirmed);
});

test('预览与发布之间入账的旧条件扣抵不会重复释放额度', t => {
  const store = openJournal(':memory:', clock);
  t.after(() => store.close());
  reserve(store, 'cut-base-004');
  const draft = store.perform('adjustment-draft', 'cut-draft-004', { data: cut, operator: '卫工' });
  // 预览之后、发布之前，又一笔按旧条件完成的扣抵入账。
  reserve(store, 'cut-late-004', { first: '2027-12', merchant: '后来门店' });
  assert.throws(() => store.perform('adjustment-publish', 'cut-publish-4a',
    { id: draft.result.id, draft: draft.result.draft, operator: '卫工' }), { code: 'stale', status: 409 });
  // 重新核对后发布范围包含两笔凭据，且第二笔的额度只释放一次。
  const refreshed = store.perform('adjustment-refresh', 'cut-refresh-4', { id: draft.result.id });
  assert.equal(refreshed.result.summary.quoteCount, 2);
  const before = budgetCheck(store.snapshot());
  store.perform('adjustment-publish', 'cut-publish-4b',
    { id: refreshed.result.id, draft: refreshed.result.draft, operator: '卫工' });
  const after = budgetCheck(store.snapshot());
  assert.equal(after.available - before.available, refreshed.result.summary.releasedTotal);
  const again = budgetCheck(store.snapshot());
  assert.equal(again.ceiling, again.available + again.reserved + again.confirmed);
});

test('调整输入、重复口径和无效发布均被拒绝', t => {
  const store = openJournal(':memory:', clock);
  t.after(() => store.close());
  reserve(store, 'cut-base-005');
  assert.throws(() => previewAdjustment(store.snapshot(), { ...cut, effective: '2026-12' }),
    { code: 'month' });
  assert.throws(() => previewAdjustment(store.snapshot(),
    { ...cut, monthlyRate: 4200, monthlyCap: 21000, annualCap: 126000 }),
    { code: 'adjustment' });
  const draft = store.perform('adjustment-draft', 'cut-draft-005', { data: cut, operator: '卫工' });
  assert.throws(() => previewAdjustment(store.snapshot(), cut), { code: 'adjustment', status: 409 });
  assert.throws(() => store.perform('adjustment-publish', 'cut-publish-5a',
    { id: 99, draft: draft.result.draft, operator: '卫工' }), { code: 'adjustment', status: 404 });
  store.perform('adjustment-publish', 'cut-publish-5b',
    { id: draft.result.id, draft: draft.result.draft, operator: '卫工' });
  assert.throws(() => store.perform('adjustment-publish', 'cut-publish-5c',
    { id: draft.result.id, draft: draft.result.draft, operator: '卫工' }),
    { code: 'adjustment', status: 409 });
  const view = adjustmentView(store.snapshot(), draft.result.id);
  assert.equal(view.status, 'published');
  assert.ok(view.impact.every(row => row.periodCount > 0));
  assert.ok(view.impact.every(row => !Object.hasOwn(row, 'periods')));
});

test('调整账册随持久化重开保留，迁移旧版无调整账册', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'county-adjust-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'work.db');
  const first = openJournal(path, clock);
  reserve(first, 'cut-base-006');
  const draft = first.perform('adjustment-draft', 'cut-draft-006', { data: cut, operator: '卫工' });
  first.perform('adjustment-publish', 'cut-publish-6',
    { id: draft.result.id, draft: draft.result.draft, operator: '卫工' });
  first.close();
  const reopened = openJournal(path, clock);
  t.after(() => reopened.close());
  const item = reopened.snapshot().adjustments[0];
  assert.equal(item.status, 'published');
  assert.equal(item.impact.length, 1);
  assert.equal(reopened.snapshot().revision, 3);

  // 旧版本账册（无 adjustments 字段）可自动迁移。
  const legacy = join(dir, 'legacy.db');
  const db = new DatabaseSync(legacy);
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE ledger(slot INTEGER PRIMARY KEY CHECK(slot=1), payload TEXT NOT NULL CHECK(json_valid(payload))) STRICT; CREATE TABLE actions(request TEXT PRIMARY KEY, seal TEXT NOT NULL, result TEXT NOT NULL CHECK(json_valid(result))) STRICT;');
  db.prepare('INSERT INTO ledger(slot,payload) VALUES(1,?)').run(JSON.stringify({ revision: 0, quotes: [] }));
  db.exec('PRAGMA user_version=1');
  db.close();
  const migrated = openJournal(legacy, clock);
  t.after(() => migrated.close());
  assert.deepEqual(migrated.snapshot().adjustments, []);
});
