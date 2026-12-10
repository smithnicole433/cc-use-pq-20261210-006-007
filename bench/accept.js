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
import { adjustInspection, seedAdjustment } from './adjust-flow.js';

async function run(chrome, assets, operation, small, prepare) {
  const store = openJournal(':memory:', () => new Date('2026-12-10T10:00:00.000Z'));
  if (prepare) prepare(store);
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
    const competition = await run(chrome, splitFolder, race, true);
    const adjustment = await run(chrome, splitFolder, adjustInspection, true, seedAdjustment);
    assert.equal(competition.phases[0].script.files.length, 2);
    const comparison = initial(split, single);
    assert.deepEqual(split.actual, single.actual);
    assert.ok(comparison.saved > 0);
    assert.equal(split.phases[0].script.files.length, 1);
    assert.equal(single.coverage.length, 1);
    assert.ok(split.coverage.length >= 6);
    const adjustOpen = adjustment.phases.find(phase => phase.name === 'adjust-open');
    const adjustWire = adjustOpen.script.transfer + adjustOpen.business.transfer;
    assert.ok(adjustWire <= 17 * 1024, '调整工作区冷开实传 ' + adjustWire + ' 字节超过 17 KiB');
    assert.ok(adjustment.cls <= 0.05, '发布查验 CLS ' + adjustment.cls + ' 超过 0.05');
    assert.equal(adjustment.actual.newOffset, 120240);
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
