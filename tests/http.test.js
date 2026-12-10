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
