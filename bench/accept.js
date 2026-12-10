import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openJournal } from '../journal/store.js';
import { server } from '../server.js';
import { build } from './build.js';
import { browser, profile } from './profile.js';
import { initial } from './timing.js';
import { race } from './competition.js';
import { narrow, office } from './flows.js';
import { adjustmentDesk } from './adjustment-flow.js';

async function run(chrome, assets, operation, small) {
  const store = openJournal(':memory:', () => new Date('2026-12-10T10:00:00.000Z'));
  const service = server(store, assets);
  try {
    service.listen(0, '127.0.0.1');
    await once(service, 'listening');
    return await profile(chrome, 'http://127.0.0.1:' + service.address().port, operation, small);
  } finally {
    await new Promise(resolve => service.close(resolve));
    store.close();
  }
}

export async function acceptance() {
  const work = await mkdtemp(join(tmpdir(), 'county-render-'));
  let chrome;
  try {
    const splitFolder = join(work, 'split'), fullFolder = join(work, 'single');
    const manifest = { split: await build('split', splitFolder), single: await build('single', fullFolder) };
    chrome = await browser();
    const split = await run(chrome, splitFolder, office, false);
    const single = await run(chrome, fullFolder, office, false);
    const mobile = await run(chrome, splitFolder, narrow, true);
    const adjustment = await run(chrome, splitFolder, adjustmentDesk, true);
    const competition = await run(chrome, splitFolder, race, true);
    assert.equal(competition.phases[0].script.files.length, 2);
    const comparison = initial(split, single);
    assert.deepEqual(split.actual, single.actual);
    assert.ok(comparison.saved > 0);
    assert.equal(split.phases[0].script.files.length, 1);
    assert.equal(single.coverage.length, 1);
    assert.ok(split.coverage.length >= 6);
    // 冷缓存直达待发布调整：脚本及业务实传（编码后）合计不超过 17 KiB。
    const cold = adjustment.phases[0];
    assert.ok(cold.script.bytes + cold.business.bytes <= 17 * 1024,
      '冷加载实传超过 17 KiB：' + (cold.script.bytes + cold.business.bytes));
    assert.ok(adjustment.cls <= 0.05, '调整工作区 CLS 超过 0.05：' + adjustment.cls);
    for (const row of [split, single, mobile, competition, adjustment]) {
      assert.equal(row.overflow, false);
      assert.deepEqual(row.errors, []);
    }
    return { comparison, split, single, mobile, competition, adjustment, manifest };
  } finally {
    await chrome?.close();
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  console.log(JSON.stringify(await acceptance(), null, 2));
}
