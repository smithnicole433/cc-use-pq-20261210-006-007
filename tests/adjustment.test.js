import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { server } from '../server.js';
import { openJournal } from '../journal/store.js';
import { quote } from '../settlement/subsidy.js';
import { details, statement } from '../journal/statement.js';
import { movements } from '../settlement/calendar.js';
import { budgetCheck } from '../settlement/statistics.js';
import { adjustmentWorkspace, previewAdjustment } from '../settlement/adjustment.js';

const timestamp = '2026-12-10T10:00:00.000Z';
const clock = () => new Date(timestamp);
const base = { county: 'brook', product: 'evenly', policy: 'reopen', use: 'upgrade',
  first: '2027-11', term: 12, amount: 12000000 };
const change = { county: 'brook', year: '2028', policy: 'reopen', use: 'upgrade',
  effective: '2028-02', rate: 3600 };

function seedBook(store) {
  const preview = quote(store.snapshot(), base);
  const held = store.perform('reserve', 'adj-test-reserve-01', { application: base,
    stamp: preview.stamp, merchant: '槐树杂货铺', operator: '许工' });
  const row = held.result;
  store.perform('conclude', 'adj-test-confirm-01', { id: 1, certificate: row.certificate,
    status: 'confirmed', operator: '卫工', note: '整笔冻结凭据确认' });
  for (const [key, month] of [['adj-test-ded-11', '2027-11'], ['adj-test-ded-12', '2027-12'],
    ['adj-test-ded-01', '2028-01']]) {
    store.perform('deduct-period', key, { id: 1, month, operator: '卫工' });
  }
  const draft = store.perform('save-adjust', 'adj-test-draft-01',
    { ...change, operator: '经办员' });
  return { row, draft: draft.result.adjustment, impact: draft.result.impact };
}

test('待发布调整只给出影响概况，不改变任何新申请测算', t => {
  const store = openJournal(':memory:', clock);
  t.after(() => store.close());
  const fresh = quote(store.snapshot(), base);
  const { impact } = seedBook(store);
  const underDraft = quote(store.snapshot(), base);
  assert.equal(underDraft.total.offset, fresh.total.offset);
  assert.deepEqual(underDraft.flow.months.map(m => m.offset),
    fresh.flow.months.map(m => m.offset));
  assert.equal(impact.firstMonth, '2028-02');
  assert.equal(impact.firstPeriod.old, 15120);
  assert.equal(impact.firstPeriod.next, 12960);
  assert.equal(impact.firstPeriod.delta, 2160);
  assert.equal(impact.oldAmount, 75600);
  assert.equal(impact.newAmount, 64800);
  assert.equal(impact.release, 10800);
  assert.equal(impact.pool.available, 247600);
  assert.equal(impact.projected.available, 258400);
  assert.equal(impact.scope.oldRate, 4200);
  assert.equal(impact.scope.rate, 3600);
  const ws = adjustmentWorkspace(store.snapshot(), { county: 'brook', year: '2028', id: '1' });
  assert.equal(ws.adjustment.status, 'draft');
  assert.equal(ws.impact.release, 10800);
});

test('预览与发布之间补记的旧条件扣抵在发布时锁定旧额，不重复释放', t => {
  const store = openJournal(':memory:', clock);
  t.after(() => store.close());
  seedBook(store);
  store.perform('deduct-period', 'adj-late-ded-feb', { id: 1, month: '2028-02', operator: '卫工' });
  const published = store.perform('publish-adjust', 'adj-test-publish-01',
    { id: 1, operator: '林经办', note: '财年比例下调' });
  const { adjustment, impact, pools } = published.result;
  assert.equal(adjustment.status, 'published');
  assert.equal(adjustment.publishRevision, 8);
  assert.equal(impact.release, 8640);
  const feb = impact.certificates[0].periods.find(p => p.month === '2028-02');
  assert.equal(feb.locked, true);
  assert.equal(feb.old, 15120);
  assert.equal(feb.next, 15120);
  assert.equal(feb.delta, 0);
  const mar = impact.certificates[0].periods.find(p => p.month === '2028-03');
  assert.equal(mar.next, 11520);
  assert.equal(pools.available, 256240);
  assert.equal(pools.confirmed, 83760);
  const state = store.snapshot();
  assert.equal(budgetCheck(state).counties.find(c => c.id === 'brook').pools['2028'].available, 256240);

  const renewed = quote(state, base);
  assert.equal(renewed.total.offset, 120240);
  const offsets = Object.fromEntries(renewed.flow.months.map(m => [m.month, m.offset]));
  assert.equal(offsets['2028-01'], 16800);
  assert.equal(offsets['2028-02'], 12960);
  assert.equal(offsets['2028-03'], 11520);
  assert.equal(offsets['2028-10'], 1440);

  const detail = details(state.quotes[0], '2028', state);
  const rowAt = month => detail.months.find(m => m.month === month);
  assert.equal(rowAt('2028-02').settled, true);
  assert.equal(rowAt('2028-02').effectiveOffset, 15120);
  assert.equal(rowAt('2028-02').effectiveNet, 1020880);
  assert.equal(rowAt('2028-03').adjusted, true);
  assert.equal(rowAt('2028-03').effectiveOffset, 11520);
  assert.equal(rowAt('2028-03').effectiveNet, 1020480);
  assert.equal(detail.overlays.length, 1);
  assert.equal(detail.deductions.length, 4);
  // 原签发 CSV 与冻结金额保持不变
  const csv = statement(state.quotes[0]);
  assert.match(csv, /槐树杂货铺.*2028-03,[0-9]+,[0-9]+,32000,0,13440,1018560/);
  assert.match(csv, /2028-02,[0-9]+,[0-9]+,36000,0,15120,1020880/);

  const report = movements(state, 'brook', '2028', 0, 50);
  assert.deepEqual(report.rows.map(r => [r.id, r.status, r.amount]), [
    [1, 'reserved', 92400], [1, 'confirmed', 92400], [1, 'adjusted', 8640]]);
  assert.equal(report.rows.at(-1).available, report.pools.available);
  assert.equal(report.rows.at(-1).confirmed, report.pools.confirmed);
});

test('发布后的第一笔新申请按新比例冻结并占用让出的额度，账册守恒', t => {
  const store = openJournal(':memory:', clock);
  t.after(() => store.close());
  seedBook(store);
  store.perform('deduct-period', 'adj-late-ded-feb-2', { id: 1, month: '2028-02', operator: '卫工' });
  store.perform('publish-adjust', 'adj-test-publish-02', { id: 1, operator: '林经办' });
  const fresh = quote(store.snapshot(), base);
  const reserved = store.perform('reserve', 'adj-post-new-reserve', { application: fresh.flow.app,
    stamp: fresh.stamp, merchant: '塘口新门店', operator: '何工' });
  assert.equal(reserved.result.id, 2);
  const pools = budgetCheck(store.snapshot()).counties.find(c => c.id === 'brook').pools['2028'];
  assert.equal(pools.reserved, 81600);
  assert.equal(pools.confirmed, 83760);
  assert.equal(pools.available, 174640);
  assert.equal(pools.ceiling, pools.available + pools.reserved + pools.confirmed);
  const report = movements(store.snapshot(), 'brook', '2028', 0, 50);
  assert.equal(report.rows.at(-1).id, 2);
  assert.equal(report.rows.at(-1).status, 'reserved');
  assert.equal(report.rows.at(-1).available, pools.available);
});

test('调整参数与状态流转校验拒绝越界和重复办理', t => {
  const store = openJournal(':memory:', clock);
  t.after(() => store.close());
  assert.throws(() => previewAdjustment(store.snapshot(), { ...change, county: 'nowhere' }), { code: 'county' });
  assert.throws(() => previewAdjustment(store.snapshot(), { ...change, year: '2026' }), { code: 'period', status: 404 });
  assert.throws(() => previewAdjustment(store.snapshot(), { ...change, effective: '2029-01' }), { code: 'effective' });
  assert.throws(() => previewAdjustment(store.snapshot(), { ...change, rate: 10001 }), { code: 'integer' });
  assert.throws(() => previewAdjustment(store.snapshot(), { ...change, use: 'seasonal' }), { code: 'use' });
  store.perform('save-adjust', 'adj-valid-draft-1', { ...change, operator: '经办员' });
  assert.throws(() => store.perform('save-adjust', 'adj-dup-draft-1', { ...change, operator: '经办员' }),
    { code: 'adjust-state', status: 409 });
  store.perform('publish-adjust', 'adj-valid-pub-1', { id: 1, operator: '林经办' });
  assert.throws(() => store.perform('publish-adjust', 'adj-double-pub-1', { id: 1, operator: '林经办' }),
    { code: 'adjust-state', status: 409 });
  assert.throws(() => store.perform('publish-adjust', 'adj-missing-pub-1', { id: 9, operator: '林经办' }),
    { code: 'adjust', status: 404 });
  const preview = quote(store.snapshot(), base);
  store.perform('reserve', 'adj-validation-reserve', { application: base, stamp: preview.stamp,
    merchant: '校验门店', operator: '许工' });
  assert.throws(() => store.perform('deduct-period', 'adj-bad-month-1', { id: 1, month: '2029-01', operator: '卫工' }),
    { code: 'month' });
  store.perform('deduct-period', 'adj-valid-ded-1', { id: 1, month: '2027-11', operator: '卫工' });
  assert.throws(() => store.perform('deduct-period', 'adj-dup-ded-1', { id: 1, month: '2027-11', operator: '卫工' }),
    { code: 'deduct', status: 409 });
});

test('调整单、扣抵与发布回执跨重启保留并可幂等重放', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'county-adjust-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'adjust.db');
  const first = openJournal(path, clock);
  seedBook(first);
  first.perform('deduct-period', 'adj-restart-ded', { id: 1, month: '2028-02', operator: '卫工' });
  const published = first.perform('publish-adjust', 'adj-restart-pub', { id: 1, operator: '林经办' });
  first.close();
  const later = openJournal(path, clock);
  t.after(() => later.close());
  const replayed = later.perform('publish-adjust', 'adj-restart-pub', { id: 1, operator: '林经办' });
  assert.deepEqual(replayed, { ...published, replayed: true });
  const ws = adjustmentWorkspace(later.snapshot(), { county: 'brook', year: '2028', id: '1' });
  assert.equal(ws.adjustment.status, 'published');
  assert.equal(ws.impact.release, 8640);
  const detail = details(later.snapshot().quotes[0], '2028', later.snapshot());
  assert.equal(detail.months.find(m => m.month === '2028-02').effectiveOffset, 15120);
});

async function startHttp(t) {
  const folder = await mkdtemp(join(tmpdir(), 'county-adjust-http-'));
  await mkdir(join(folder, 'assets'));
  await writeFile(join(folder, 'assets', 'main-adjust.js'), 'export {};');
  await writeFile(join(folder, 'index.html'), '<title>县域门店融资测算台</title>');
  const store = openJournal(join(folder, 'state.sqlite3'), clock);
  const service = server(store, folder);
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(async () => { await new Promise(resolve => service.close(resolve)); store.close();
    await rm(folder, { recursive: true, force: true }); });
  const address = 'http://127.0.0.1:' + service.address().port;
  const get = path => fetch(address + path);
  const post = (path, data) => fetch(address + '/api/' + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  return { address, get, post };
}

test('HTTP 调整预览、建单、发布、凭据核对与发布后测算贯通', async t => {
  const { get, post } = await startHttp(t);
  const preview = await (await post('adjust-preview', change)).json();
  assert.equal(preview.firstMonth, '2028-02');
  assert.equal(preview.release, 0);

  const quote1 = await (await post('preview', base)).json();
  const reserve = await post('reserve', { request: 'adj-http-reserve', data: { application: base,
    stamp: quote1.stamp, merchant: '溪桥老铺', operator: '许工' } });
  assert.equal(reserve.status, 201);
  const issued = await reserve.json();
  await post('conclude', { request: 'adj-http-confirm', data: { id: 1,
    certificate: issued.result.certificate, status: 'confirmed', operator: '卫工', note: '确认' } });
  for (const [key, month] of [['adj-http-d1', '2027-11'], ['adj-http-d2', '2027-12'], ['adj-http-d3', '2028-01']]) {
    const r = await post('deduct-period', { request: key + '-key', data: { id: 1, month, operator: '卫工' } });
    assert.equal(r.status, 201);
  }
  const draft = await post('save-adjust', { request: 'adj-http-draft', data: { ...change, operator: '经办员' } });
  assert.equal(draft.status, 201);
  const draftBody = await draft.json();
  assert.equal(draftBody.result.adjustment.id, 1);
  const ws1 = await (await get('/api/adjustment?county=brook&year=2028&id=1')).json();
  assert.equal(ws1.adjustment.status, 'draft');
  assert.equal(ws1.impact.release, 10800);

  const late = await post('deduct-period', { request: 'adj-http-late', data: { id: 1, month: '2028-02', operator: '卫工' } });
  assert.equal(late.status, 201);
  const published = await post('publish-adjust', { request: 'adj-http-publish',
    data: { id: 1, operator: '林经办', note: '发布' } });
  assert.equal(published.status, 201);
  const pubBody = await published.json();
  assert.equal(pubBody.result.impact.release, 8640);
  assert.equal(pubBody.result.pools.available, 256240);

  const detail = await (await get('/api/statement?id=1&year=2028')).json();
  assert.equal(detail.overlays.length, 1);
  assert.equal(detail.months.find(m => m.month === '2028-03').effectiveOffset, 11520);
  assert.equal(detail.months.find(m => m.month === '2028-02').effectiveOffset, 15120);
  const after = await (await post('preview', base)).json();
  assert.equal(after.total.offset, 120240);
  const ws2 = await (await get('/api/adjustment?county=brook&year=2028&id=1')).json();
  assert.equal(ws2.adjustment.status, 'published');
  assert.equal(ws2.pool.available, 256240);
  assert.equal(ws2.impact.release, 8640);
  assert.equal((await get('/api/adjustment?county=brook&year=2026')).status, 404);
  assert.equal((await get('/api/adjustment?county=brook')).status, 400);
});
