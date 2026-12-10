import { DatabaseSync } from 'node:sqlite';
import { dirname, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';
import { directory } from '../terms/catalog.js';
import { must } from '../terms/checks.js';
import { budget } from '../settlement/adjustment.js';
import { digest } from '../settlement/digest.js';
import { placeHold, resolveHold, verifyDecision } from '../settlement/decisions.js';
import { adjustmentDigest, adjustmentInput, operatorName, previewAdjustment } from '../settlement/adjustment.js';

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
  'adjustment-draft': saveDraft, 'adjustment-refresh': refreshDraft,
  'adjustment-publish': publishDraft };

function check(state) {
  must(Array.isArray(state.quotes) && Number.isSafeInteger(state.revision) && state.revision >= state.quotes.length,
    'storage', '额度账册损坏', 500);
  must(Array.isArray(state.adjustments), 'storage', '调整账册损坏', 500);
  const revisions = [];
  for (const [index, row] of state.quotes.entries()) {
    must(row.id === index + 1, 'storage', '测算编号失去连续性', 500);
    verifyDecision(row);
    revisions.push(row.revision);
    if (row.outcome) {
      must(row.outcome.revision > row.revision, 'storage', '确认早于预留', 500);
      revisions.push(row.outcome.revision);
    }
  }
  for (const [index, item] of state.adjustments.entries()) {
    must(item.id === index + 1, 'storage', '调整编号失去连续性', 500);
    must(['draft', 'published'].includes(item.status), 'storage', '调整状态不合法', 500);
    must(item.draft === digest({ request: item.request, revision: item.baseRevision }),
      'storage', '调整预览凭据不一致', 500);
    must(adjustmentDigest(item) === item.seal, 'storage', '调整影响范围凭据不一致', 500);
    // 草稿只在预览修订号留痕；发布动作本身占用下一个连续修订号。
    revisions.push(item.revision);
    if (item.published) {
      must(item.published.revision > item.revision, 'storage', '发布早于预览', 500);
      revisions.push(item.published.revision);
    }
  }
  // 预留、办理和已发布调整各占一个连续修订号；草稿刷新不推进修订号，
  // 其预览修订号会被随后的实际扣抵动作复用，因此草稿留痕的修订号从连续性校验豁免。
  const revisionSeen = new Set();
  for (const revision of revisions) {
    must(Number.isSafeInteger(revision) && revision >= 1 && revision <= state.revision,
      'storage', '额度变动次序越界', 500);
    revisionSeen.add(revision);
  }
  const draftRevisions = new Set(state.adjustments
    .filter(item => item.status === 'draft').map(item => item.revision));
  for (let revision = 1; revision <= state.revision; revision++) {
    if (draftRevisions.has(revision)) continue;
    must(revisionSeen.has(revision), 'storage', '额度变动次序不完整', 500);
  }
  const scopes = new Set();
  for (const item of state.adjustments) {
    const scope = item.request.county + '|' + item.request.policy;
    must(!scopes.has(scope), 'storage', '同一口径出现重复调整', 500);
    scopes.add(scope);
  }
  for (const county of directory().counties) {
    must(Object.values(budget(state, county.id)).every(row => row.available >= 0),
      'storage', '年度池超出预算', 500);
  }
}

// 预览调整并固化为草稿；发布前不影响任何新申请和年度池。
function saveDraft(state, raw, at) {
  const preview = previewAdjustment(state, raw.data);
  must(preview.summary.fitsPool, 'pool', '调整后年度额度不足，无法办理', 409);
  const item = {
    id: state.adjustments.length + 1,
    status: 'draft',
    at,
    revision: state.revision + 1,
    baseRevision: state.revision,
    request: preview.request,
    draft: preview.draft,
    seal: adjustmentDigest({ request: preview.request, impact: preview.impact, summary: preview.summary }),
    summary: preview.summary,
    impact: preview.impact,
    operator: operatorName(raw.operator),
    published: null,
  };
  state.adjustments.push(item);
  return item;
}

// 预览后账册发生新扣抵时，经办人在同一草稿上重新核对发布范围，不新增调整编号。
function refreshDraft(state, raw, at) {
  must(Number.isSafeInteger(raw.id), 'adjustment', '调整编号无效');
  const item = state.adjustments[raw.id - 1];
  must(item && item.id === raw.id, 'adjustment', '找不到这份调整', 404);
  must(item.status === 'draft', 'adjustment', '这份调整已发布', 409);
  const preview = previewAdjustment({ ...state, adjustments: state.adjustments
    .filter(row => row.id !== item.id) }, item.request);
  must(preview.summary.fitsPool, 'pool', '调整后年度额度不足，无法办理', 409);
  item.impact = preview.impact;
  item.summary = preview.summary;
  item.seal = adjustmentDigest({ request: item.request, impact: preview.impact, summary: preview.summary });
  item.baseRevision = state.revision;
  item.draft = preview.draft;
  item.operator = raw.operator ? operatorName(raw.operator) : item.operator;
  item.at = at;
  return item;
}

// 发布草稿：草稿预览之后若有新的实际扣抵进入账册，状态修订已变，必须重新预览，
// 从而避免同一笔额度被重复释放。
function publishDraft(state, raw, at) {
  must(Number.isSafeInteger(raw.id), 'adjustment', '调整编号无效');
  const item = state.adjustments[raw.id - 1];
  must(item && item.id === raw.id, 'adjustment', '找不到这份调整', 404);
  must(item.status === 'draft', 'adjustment', '这份调整已发布', 409);
  must(raw.draft === item.draft, 'stale', '预览后账册已有新的扣抵，请重新核对发布范围', 409);
  const preview = previewAdjustment({ ...state, adjustments: state.adjustments
    .filter(row => row.id !== item.id) }, item.request);
  must(preview.summary.fitsPool, 'pool', '调整后年度额度不足，无法发布', 409);
  must(adjustmentDigest({ request: item.request, impact: preview.impact,
    summary: preview.summary }) === item.seal, 'stale', '发布范围已变化，请重新预览', 409);
  item.status = 'published';
  item.published = { at, revision: state.revision + 1, operator: operatorName(raw.operator) };
  return item;
}

export function openJournal(filename, clock = () => new Date()) {
  if (filename !== ':memory:') mkdirSync(dirname(resolve(filename)), { recursive: true });
  const db = new DatabaseSync(filename);
  try {
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    must([0, 1, 2].includes(version), 'storage', '额度账册版本不受支持', 500);
    db.exec('BEGIN IMMEDIATE;' + schema);
    db.prepare('INSERT OR IGNORE INTO ledger(slot,payload) VALUES(1,?)')
      .run(JSON.stringify({ revision: 0, quotes: [], adjustments: [] }));
    db.exec('PRAGMA user_version=2; COMMIT;');
    must(db.prepare('PRAGMA quick_check').get().quick_check === 'ok', 'storage', '账册完整性检查失败', 500);
    const stored = JSON.parse(db.prepare('SELECT payload FROM ledger WHERE slot=1').get().payload);
    if (!Array.isArray(stored.adjustments)) {
      stored.adjustments = [];
      db.prepare('UPDATE ledger SET payload=? WHERE slot=1').run(JSON.stringify(stored));
    }
    check(stored);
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
      // 刷新草稿只重算发布范围，不产生新的额度变动，其余动作各占一个连续修订号。
      const receipt = { result,
        revision: action === 'adjustment-refresh' ? state.revision : ++state.revision,
        replayed: false };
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
