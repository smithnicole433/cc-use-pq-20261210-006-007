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
import { ADJUST_SCENARIO, adjustInspection, seedAdjustment } from './adjust-flow.js';

export const KIB = 1024;
export const BUDGET_BYTES = 17 * KIB;
export const CLS_LIMIT = 0.05;

export async function runAdjustmentCheck() {
  const work = await mkdtemp(join(tmpdir(), 'county-adjust-check-'));
  let chrome;
  const store = openJournal(':memory:', () => new Date('2026-12-10T10:00:00.000Z'));
  const assets = await build('split', join(work, 'split'));
  const service = server(store, join(work, 'split'));
  try {
    seedAdjustment(store);
    service.listen(0, '127.0.0.1');
    await once(service, 'listening');
    chrome = await browser();
    const origin = 'http://127.0.0.1:' + service.address().port;
    const run = await profile(chrome, origin, adjustInspection, true);
    const openPhase = run.phases.find(phase => phase.name === 'adjust-open');
    assert.ok(openPhase, '缺少 adjust-open 计量阶段');
    const wire = openPhase.script.transfer + openPhase.business.transfer;
    const body = openPhase.script.bytes + openPhase.business.bytes;
    const gate = {
      phase: 'adjust-open', budget: BUDGET_BYTES,
      scriptWire: openPhase.script.transfer, businessWire: openPhase.business.transfer,
      wireTotal: wire, scriptBody: openPhase.script.bytes, businessBody: openPhase.business.bytes,
      bodyTotal: body,
      files: [...openPhase.script.files, ...openPhase.business.files].map(file => ({
        path: file.path, body: file.body, transfer: file.transfer,
      })),
      pass: wire <= BUDGET_BYTES,
    };
    assert.ok(gate.pass, '冷开脚本与业务实传 ' + wire + ' 字节超过 17 KiB 预算 ' + BUDGET_BYTES);
    assert.equal(run.overflow, false, '窄屏出现横向溢出');
    assert.deepEqual(run.errors, [], '浏览器运行错误: ' + run.errors.join(' | '));
    assert.ok(run.cls <= CLS_LIMIT, '发布查验 CLS ' + run.cls + ' 超过 ' + CLS_LIMIT);
    return {
      chromium: run.chromium, viewport: { width: 390, height: 844 },
      throttling: { cpuRate: 3, latencyMs: 52, downKbps: 610, upKbps: 230 },
      gate, cls: run.cls, overflow: run.overflow, errors: run.errors,
      phases: run.phases.map(phase => ({ name: phase.name, elapsed: phase.elapsed,
        scriptWire: phase.script.transfer, businessWire: phase.business.transfer,
        scriptBytes: phase.script.bytes, businessBytes: phase.business.bytes })),
      evidenceRequests: run.actual.evidenceRequests,
      requests: run.actual.requests,
      scenario: ADJUST_SCENARIO,
      verified: {
        open: run.actual.open, back: run.actual.back, published: run.actual.published,
        newQuoteTotal: run.actual.newOffset, seal: run.actual.seal,
        febAdjusted: run.actual.febAdjusted, marAdjusted: run.actual.marAdjusted,
        requestCount: run.actual.requestCount,
      },
      manifest: assets.chunks.map(chunk => ({ file: chunk.file, size: chunk.size, brotli: chunk.brotli })),
    };
  } finally {
    await new Promise(resolve => service.close(resolve));
    store.close();
    await chrome?.close();
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const report = await runAdjustmentCheck();
  console.log(JSON.stringify(report, null, 2));
  console.error('调整查验通过：冷开实传 ' + report.gate.wireTotal + ' / 17408 字节，CLS ' + report.cls);
}
