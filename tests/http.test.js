import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { server } from '../server.js';
import { openJournal } from '../journal/store.js';

const app = { county: 'field', product: 'seasonal', policy: 'reopen', use: 'upgrade',
  first: '2027-11', term: 12, amount: 6000000 };

async function start(t) {
  const folder = await mkdtemp(join(tmpdir(), 'county-http-'));
  await mkdir(join(folder, 'assets'));
  await writeFile(join(folder, 'assets', 'main-123abc.js'), 'export {};');
  await writeFile(join(folder, 'index.html'), '<title>县域门店融资测算台</title>');
  const store = openJournal(join(folder, 'state.sqlite3'), () => new Date('2026-12-10T10:00:00.000Z'));
  const service = server(store, folder);
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(async () => {
    await new Promise(resolve => service.close(resolve));
    store.close();
    await rm(folder, { recursive: true, force: true });
  });
  const address = 'http://127.0.0.1:' + service.address().port;
  const get = path => fetch(address + path);
  const post = (path, data) => fetch(address + '/api/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  return { address, get, post };
}

test('HTTP 比选、预留、确认、逐月曲线与年度账册贯通同一凭据', async t => {
  const { get, post } = await start(t);
  const flow = (await (await post('compare', { primary: app, alternative: { ...app, product: 'evenly' } })).json());
  assert.equal(flow.primary.flow.app.product, 'seasonal');
  assert.equal(flow.alternative.flow.app.product, 'evenly');
  assert.notEqual(flow.difference.cost, 0);
  assert.notEqual(flow.difference.peak, 0);
  const payload = { request: 'linked-http-1', data: { application: app, stamp: flow.primary.stamp,
    merchant: '后街门店', operator: '值班员' } };
  const hold = await post('reserve', payload);
  assert.equal(hold.status, 201);
  const issued = await hold.json();
  const again = await post('reserve', payload);
  assert.equal(again.status, 200);
  assert.deepEqual(await again.json(), { ...issued, replayed: true });
  const first = await get('/api/csv?id=1');
  assert.equal(first.headers.get('content-disposition'), 'attachment; filename="quote-1.csv"');
  const original = await first.text();
  assert.match(original, /后街门店.*2027-11/);
  const detail = await (await get('/api/statement?id=1&year=2028')).json();
  assert.equal(detail.months.length, 10);
  assert.equal(detail.status, 'reserved');
  const written = await post('conclude', { request: 'linked-http-2', data: {
    id: 1, certificate: detail.certificate, status: 'confirmed', operator: '复核员', note: '完成核对',
  } });
  assert.equal(written.status, 201);
  assert.equal((await written.json()).result.status, 'confirmed');
  assert.equal(await (await get('/api/csv?id=1')).text(), original);
  const chart = await (await get('/api/chart?id=1')).json();
  assert.equal(chart.periods.length, 12);
  assert.equal(chart.periods[0].net, detail.fiscal[0].net - chart.periods[1].net);
  const movements = await (await get('/api/movements?county=field&year=2027')).json();
  assert.equal(movements.rows.length, 2);
  assert.equal(movements.rows[1].status, 'confirmed');
  assert.equal(movements.pools.reserved, 0);
  assert.equal(movements.pools.confirmed, detail.fiscal[0].offset);
  const csv = await get('/api/movement-csv?county=field&year=2027');
  assert.equal(csv.headers.get('content-disposition'), 'attachment; filename="field-2027.csv"');
  assert.match(await csv.text(), /后街门店.*confirmed/);
});

test(' HTTP 竞态组只采纳一份原报价，参数失败保留状态', async t => {
  const { get, post } = await start(t);
  const first = await post('preview', app);
  assert.equal(first.status, 200);
  const valid = await first.json();
  const reserve = { application: app, stamp: valid.stamp, merchant: '滨河店', operator: '日期负责人' };
  const replies = await Promise.all([post('reserve', { request: 'race-001-0', data: reserve }),
    post('reserve', { request: 'race-002-0', data: reserve })]);
  assert.deepEqual(replies.map(row => row.status).sort(), [201, 409]);
  const reject = await replies.find(row => row.status === 409).json();
  assert.equal(reject.code, 'stale');
  const found = await (await get('/api/list?county=field&status=reserved')).json();
  assert.equal(found.revision, 1);
  assert.equal(found.rows.length, 1);
  const unknown = await get('/api/statement?id=10000000000');
  assert.equal(unknown.status, 400);
  assert.equal((await get('/api/statement?id=2')).status, 404);
  assert.equal((await get('/api/statement?id=1&year=a')).status, 400);
  assert.equal((await get('/api/movements?county=field&year=2027&limit=abc')).status, 400);
  assert.equal((await get('/api/movements?county=field&year=2027&limit=101')).status, 400);
  assert.equal((await post('preview', { ...app, county: 'unknown' })).status, 400);
  assert.equal((await get('/api/list?status=unknown')).status, 400);
  const stats = await (await get('/api/pools')).json();
  assert.equal(stats.confirmed, 0);
  assert.equal(stats.reserved, valid.total.offset);
  assert.equal(stats.ceiling, stats.available + stats.reserved);
});

test('调整预览、待发布工作区、发布与老凭据调整后待缴在同一账册贯通', async t => {
  const { get, post } = await start(t);
  const flow = (await (await post('compare', { primary: app, alternative: { ...app, product: 'evenly' } })).json());
  const hold = await post('reserve', { request: 'adjust-http-1', data: {
    application: app, stamp: flow.primary.stamp, merchant: '后街门店', operator: '值班员' } });
  assert.equal(hold.status, 201);
  const cut = { county: 'field', policy: 'reopen', effective: '2028-01',
    monthlyRate: 3000, monthlyCap: 21000, annualCap: 126000 };
  const preview = await post('adjustment-preview', cut);
  assert.equal(preview.status, 200);
  const draft = await preview.json();
  assert.equal(draft.summary.firstMonth, '2028-01');
  assert.ok(draft.summary.releasedTotal > 0);
  // 发布前调整列表里没有记录，新申请仍旧口径。
  const empty = await (await get('/api/adjustments')).json();
  assert.deepEqual(empty.rows, []);
  const saved = await post('adjustment-draft', { request: 'adjust-http-2',
    data: { data: cut, operator: '复核员' } });
  assert.equal(saved.status, 201);
  const item = (await saved.json()).result;
  assert.equal(item.status, 'draft');
  const workspace = await (await get('/api/adjustment?id=' + item.id)).json();
  assert.equal(workspace.impact.length, 1);
  assert.equal(workspace.summary.firstMonth, '2028-01');
  const basis = await (await get('/api/adjustment?id=' + item.id + '&quote=1')).json();
  assert.equal(basis.periods[0].month, '2028-01');
  assert.ok(basis.periods[0].newOffset < basis.periods[0].oldOffset);
  assert.equal(basis.periods[0].newOffset - basis.periods[0].oldOffset, basis.periods[0].delta);
  // 发布前凭据页不显示调整后待缴。
  const before = await (await get('/api/statement?id=1')).json();
  assert.ok(before.basis.every(row => row.adjusted === null));
  const published = await post('adjustment-publish', { request: 'adjust-http-3', data: {
    id: item.id, draft: item.draft, operator: '复核员' } });
  assert.equal(published.status, 201);
  assert.equal((await published.json()).result.status, 'published');
  // 重复发布与重复草稿都被拒绝。
  assert.equal((await post('adjustment-publish', { request: 'adjust-http-4', data: {
    id: item.id, draft: item.draft, operator: '复核员' } })).status, 409);
  assert.equal((await post('adjustment-draft', { request: 'adjust-http-5',
    data: { data: cut, operator: '复核员' } })).status, 409);
  // 发布后：老凭据可查调整后待缴，新申请的 2028-01 按新口径。
  const after = await (await get('/api/statement?id=1')).json();
  const changed = after.basis.filter(row => row.adjusted);
  assert.equal(changed.length, 10);
  assert.equal(changed[0].month, '2028-01');
  assert.ok(changed[0].adjusted.offset < changed[0].issuedOffset);
  const fresh = await (await post('preview', app)).json();
  assert.equal(fresh.flow.months.find(row => row.month === '2028-01').offset, changed[0].adjusted.offset);
  assert.equal(fresh.flow.months.find(row => row.month === '2027-11').basis, 'issued');
  const list = await (await get('/api/adjustments?county=field')).json();
  assert.equal(list.rows.length, 1);
  assert.equal(list.rows[0].status, 'published');
  // 无效编号返回结构化错误。
  assert.equal((await get('/api/adjustment?id=abc')).status, 400);
  assert.equal((await get('/api/adjustment?id=99')).status, 404);
});

test('缓存区分固定构建资源和办理结果，异常请求只返回结构化错误', async t => {
  const { address, get, post } = await start(t);
  const index = await get('/');
  assert.equal(index.headers.get('cache-control'), 'no-cache');
  assert.match(await index.text(), /融资测算台/);
  const js = await get('/assets/main-123abc.js');
  assert.match(js.headers.get('content-type'), /javascript/);
  assert.match(js.headers.get('cache-control'), /immutable/);
  assert.equal(await js.text(), 'export {};');
  const api = await get('/api/pools');
  assert.equal(api.headers.get('cache-control'), 'no-store');
  assert.equal(api.headers.get('x-content-type-options'), 'nosniff');
  const bounds = await post('preview', { idea: '超'.repeat(3000) });
  assert.equal(bounds.status, 413);
  assert.equal((await bounds.json()).code, 'size');
  const body = await fetch(address + '/api/preview', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'x',
  });
  assert.equal(body.status, 400);
  assert.equal((await body.json()).code, 'json');
  assert.equal((await fetch(address + '/api/preview', { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await fetch(address + '/assets/main-123abc.js', { method: 'POST' })).status, 405);
  assert.equal((await get('/package.json')).status, 404);
  assert.equal((await get('/api/movement-csv?county=field&year=2026')).status, 404);
  assert.equal((await get('/api/list')).headers.get('cache-control'), 'no-store');
});
