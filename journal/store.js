import { DatabaseSync } from 'node:sqlite';
import { dirname, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { directory } from '../terms/catalog.js';
import { must } from '../terms/checks.js';
import { budget, digest } from '../settlement/subsidy.js';
import { placeHold, resolveHold, verifyDecision } from '../settlement/decisions.js';
import { createAdjustment, publishAdjustment, recordDeduction } from '../settlement/adjustment.js';

const schema = `
CREATE TABLE IF NOT EXISTS ledger (
  slot INTEGER PRIMARY KEY CHECK(slot=1),
  payload TEXT NOT NULL CHECK(json_valid(payload))
) STRICT;
CREATE TABLE IF NOT EXISTS actions (
  request TEXT PRIMARY KEY, seal TEXT NOT NULL,
  result TEXT NOT NULL CHECK(json_valid(result))
) STRICT;
`;
const actions = { reserve: placeHold, conclude: resolveHold,
  'save-adjust': createAdjustment, 'publish-adjust': publishAdjustment, 'deduct-period': recordDeduction };

function check(state) {
  must(Array.isArray(state.quotes) && Number.isSafeInteger(state.revision) && state.revision >= state.quotes.length,
    'storage', '额度账册损坏', 500);
  state.adjustments ??= [];
  const revisions = [];
  for (const [index, row] of state.quotes.entries()) {
    must(row.id === index + 1, 'storage', '测算编号失去连续性', 500);
    verifyDecision(row);
    revisions.push(row.revision);
    if (row.outcome) {
      must(row.outcome.revision > row.revision, 'storage', '确认早于预留', 500);
      revisions.push(row.outcome.revision);
    }
    for (const deduction of Object.values(row.deductions ?? {})) revisions.push(deduction.revision);
  }
  for (const adjustment of state.adjustments) {
    revisions.push(adjustment.revision);
    if (adjustment.status === 'published') {
      must(adjustment.publishRevision > adjustment.revision, 'storage', '发布早于建单', 500);
      revisions.push(adjustment.publishRevision);
    }
  }
  const ordered = revisions.sort((a, b) => a - b);
  must(ordered.length === state.revision &&
    ordered.every((revision, i) => revision === i + 1) &&
    new Set(ordered).size === ordered.length, 'storage', '额度变动次序不完整', 500);
  for (const county of directory().counties) {
    must(Object.values(budget(state, county.id)).every(row => row.available >= 0),
      'storage', '年度池超出预算', 500);
  }
}

export function openJournal(filename, clock = () => new Date()) {
  if (filename !== ':memory:') mkdirSync(dirname(resolve(filename)), { recursive: true });
  const db = new DatabaseSync(filename);
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    must([0, 1].includes(version), 'storage', '额度账册版本不受支持', 500);
    db.exec('BEGIN IMMEDIATE;' + schema);
    db.prepare('INSERT OR IGNORE INTO ledger(slot,payload) VALUES(1,?)')
      .run(JSON.stringify({ revision: 0, quotes: [], adjustments: [] }));
    db.exec('PRAGMA user_version=1; COMMIT;');
    must(db.prepare('PRAGMA quick_check').get().quick_check === 'ok', 'storage', '账册完整性检查失败', 500);
    const initial = JSON.parse(db.prepare('SELECT payload FROM ledger WHERE slot=1').get().payload);
    initial.adjustments ??= [];
    check(initial);
  } catch (error) {
    db.close();
    throw error;
  }
  const read = db.prepare('SELECT payload FROM ledger WHERE slot=1');
  const update = db.prepare('UPDATE ledger SET payload=? WHERE slot=1');
  const replay = db.prepare('SELECT seal,result FROM actions WHERE request=?');
  const save = db.prepare('INSERT INTO actions VALUES(?,?,?)');
  const snapshot = () => JSON.parse(read.get().payload);

  function perform(action, key, data) {
    must(Object.hasOwn(actions, action), 'action', '不存在这个办理操作', 404);
    must(typeof key === 'string' && /^[\w-]{8,100}$/.test(key), 'key', '办理号格式无效');
    must(data && typeof data === 'object' && !Array.isArray(data), 'body', '提交应为对象');
    const seal = digest({ action, data });
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = replay.get(key);
      if (existing) {
        must(existing.seal === seal, 'key', '办理号不能用于不同请求', 409);
        db.exec('COMMIT');
        return { ...JSON.parse(existing.result), replayed: true };
      }
      const state = snapshot();
      const result = actions[action](state, data, clock().toISOString());
      const receipt = { result, revision: ++state.revision, replayed: false };
      check(state);
      update.run(JSON.stringify(state));
      save.run(key, seal, JSON.stringify(receipt));
      db.exec('COMMIT');
      return receipt;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return { snapshot, perform, close: () => db.close() };
}
