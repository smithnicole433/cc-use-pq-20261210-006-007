import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from '../bench/build.js';
import { covered, initial, locations, resources, shiftScore } from '../bench/timing.js';
import { coordinates } from '../browser/chart.js';

test('实物构建包含按需报价、图形与额度组件，整包行为共享同一入口', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'county-build-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const split = await build('split', join(dir, 'split'));
  const single = await build('single', join(dir, 'single'));
  const main = split.chunks.find(row => row.entry);
  assert.equal(main.dynamic.length, 7);
  assert.equal(single.chunks.length, 1);
  assert.ok(main.size < single.chunks[0].size);
  assert.ok(main.brotli < single.chunks[0].brotli);
  assert.ok(!main.modules.includes('browser/cash-panel.js'));
  assert.ok(!main.modules.includes('browser/chart.js'));
  assert.ok(!main.modules.includes('browser/adjust.js'));
  assert.ok(split.chunks.some(row => row.modules.includes('browser/treasury.js')));
  assert.ok(split.chunks.some(row => row.modules.includes('browser/adjustments.js')));
  assert.ok(split.chunks.some(row => row.modules.includes('browser/adjust.js')));
  assert.ok(single.chunks[0].modules.includes('browser/cash-panel.js'));
  for (const chunk of split.chunks) {
    assert.match(chunk.file, /^\/assets\/[a-z\d-]+-[a-f0-9]+\.js$/);
    assert.equal((await readFile(join(dir, 'split', chunk.file))).byteLength, chunk.size);
  }
  const html = await readFile(join(dir, 'split', 'index.html'), 'utf-8');
  assert.ok(html.includes(main.file));
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'split', 'manifest.json'), 'utf8')), split);
  await assert.rejects(build('invalid', dir), RangeError);
});

test('真实计量口径按完成时点分段并记首次归属', () => {
  const row = (path, start, end, size, wire) => ({ name: 'http://localhost' + path, startTime: start,
    responseEnd: end, encodedBodySize: size, transferSize: wire });
  const entries = [
    row('/assets/main-a.js', 1, 10, 4000, 4300),
    row('/api/pools?a=1', 12, 20, 1500, 1800),
    row('/site.css', 2, 17, 900, 1200),
    row('/assets/chart-b.js', 19, 30, 2500, 2800),
    row('/api/chart', 31, 34, 600, 900),
    row('/assets/main-a.js', 38, 40, 4000, 0),
  ];
  const first = resources(entries, 0, 20);
  const second = resources(entries, 20, 40);
  assert.equal(first.script.bytes, 4000);
  assert.equal(first.business.bytes, 1500);
  assert.equal(second.script.bytes, 6500);
  assert.equal(second.script.transfer, 2800);
  assert.equal(second.script.files[0].started, 19);
  assert.equal(second.business.files[0].path, '/api/chart');
  assert.deepEqual(locations([{ name: 'initial', ...first }, { name: 'chart', ...second }]), [
    { path: '/assets/main-a.js', first: 'initial', bytes: 4000 },
    { path: '/assets/chart-b.js', first: 'chart', bytes: 2500 },
  ]);
  assert.deepEqual(initial({ phases: [first] }, { phases: [{ script: { bytes: 10000 } }] }),
    { split: 4000, single: 10000, saved: 6000, percent: 60 });
});

test('归因覆盖执行、累计位移和可见图形的真实业务边界', () => {
  const entries = [{ time: 4, value: 0.12 }, { time: 600, value: 0.3, recent: true },
    { time: 700, value: 0.08 }, { time: 2800, value: 0.05 }];
  assert.equal(shiftScore(entries), 0.2);
  assert.equal(shiftScore([]), 0);
  const fn = count => ({ ranges: [{ count }] });
  const output = covered([
    { url: 'http://local/assets/main.js', functions: [fn(1), fn(0)] },
    { url: 'http://external/assets/main.js', functions: [fn(1)] },
    { url: 'http://local/assets/chart.js', functions: [fn(1)] },
  ], 'http://local');
  assert.deepEqual(output, [
    { path: '/assets/chart.js', functions: 1, executed: 1 },
    { path: '/assets/main.js', functions: 2, executed: 1 },
  ]);
  const first = { month: '2027-11', gross: 30000, net: 25000, offset: 5000 };
  const later = { month: '2027-12', gross: 44000, net: 44000, offset: 0 };
  const coords = coordinates([first, later], 640, 200);
  assert.ok(coords[0].x < coords[1].x);
  assert.ok(coords[0].grossY < coords[0].netY);
  assert.equal(coords[1].grossY, coords[1].netY);
  assert.ok(coords[1].grossY < coords[0].grossY);
  assert.deepEqual(coordinates([], 640, 200), []);
});
