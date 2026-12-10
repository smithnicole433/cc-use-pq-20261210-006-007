import { county, policy } from '../terms/catalog.js';
import { digest } from './digest.js';
import { int, label, month, must, rounded } from '../terms/checks.js';

const earliest = '2027-01';
const latest = '2029-12';

// 已发布调整对单笔凭据、单个月份的贴息差额，叠加到年度池上。
function overrideMap(state) {
  const map = new Map();
  for (const item of state.adjustments ?? []) {
    if (item.status !== 'published') continue;
    for (const affected of item.impact) {
      for (const period of affected.periods) {
        map.set(affected.id + '|' + period.month, period.delta);
      }
    }
  }
  return map;
}

// 年度池：凭据原签发贴息叠加已发布调整的逐期差额，已释放凭据不计入。
export function budget(state, countyId) {
  const depot = county(countyId);
  const pools = Object.fromEntries(Object.entries(depot.annual).map(([year, ceiling]) =>
    [year, { ceiling, reserved: 0, confirmed: 0, available: ceiling }]));
  const overrides = overrideMap(state);
  for (const quote of state.quotes) {
    if (quote.flow.app.county !== countyId || quote.status === 'cancelled') continue;
    const key = quote.status === 'confirmed' ? 'confirmed' : 'reserved';
    for (const row of quote.flow.months) {
      const slot = pools[row.month.slice(0, 4)];
      if (slot) {
        const offset = row.offset + (overrides.get(quote.id + '|' + row.month) ?? 0);
        slot[key] += offset;
        slot.available -= offset;
      }
    }
  }
  return pools;
}

export function adjustmentInput(raw) {
  must(raw && typeof raw === 'object' && !Array.isArray(raw), 'adjustment', '调整信息不完整');
  const region = county(raw.county);
  must(region, 'county', '请选择县域');
  const base = policy(raw.policy);
  must(base, 'policy', '请选择贴息口径');
  const effective = month(raw.effective);
  must(effective >= earliest && effective <= latest, 'month', '生效月份不在可调区间内');
  const monthlyRate = int(raw.monthlyRate, 0, 10000, '月贴息比例');
  const monthlyCap = int(raw.monthlyCap, 0, 10000000, '月度上限');
  const annualCap = int(raw.annualCap, 0, 100000000, '年度上限');
  must(monthlyCap <= annualCap, 'cap', '月度上限不能高于年度上限');
  return { county: region.id, policy: base.id, effective, monthlyRate, monthlyCap, annualCap };
}

export function adjustedRule(base, change) {
  return { ...base, monthlyRate: change.monthlyRate, monthlyCap: change.monthlyCap,
    annualCap: change.annualCap };
}

function sameRule(base, change) {
  return base.monthlyRate === change.monthlyRate && base.monthlyCap === change.monthlyCap &&
    base.annualCap === change.annualCap;
}

function activeAt(state, countyId, policyId, monthValue) {
  return (state.adjustments ?? []).find(item => item.status === 'published' &&
    item.request.county === countyId && item.request.policy === policyId &&
    item.request.effective <= monthValue);
}

export function ruleForMonth(state, app, monthValue) {
  const base = policy(app.policy);
  const change = activeAt(state, app.county, app.policy, monthValue);
  return change ? adjustedRule(base, change.request) : base;
}

function acceptedUse(rule, app) {
  return rule.uses.includes(app.use) && app.term >= rule.minTerm;
}

// 单笔申报在指定月份按给定口径可计入的贴息，沿用年度桶与年度池约束。
export function monthOffset(rule, line, used, poolAvailable) {
  const year = line.month.slice(0, 4);
  const current = used[year] ?? 0;
  const potential = rounded(line.interest, rule.monthlyRate, 10000);
  const cap = Math.min(potential, rule.monthlyCap, rule.annualCap - current);
  const offset = Math.max(0, Math.min(cap, poolAvailable - current));
  const reason = !cap ? 'annual-cap' : offset < cap ? 'pool' : 'applied';
  used[year] = current + offset;
  return { offset, reason };
}

// 重算一笔已签发凭据在调整口径下的逐期贴息；已实际抵扣的月份保持原签发内容。
function quoteImpact(state, row, change) {
  const app = row.flow.app;
  if (app.county !== change.county || app.policy !== change.policy || row.status === 'cancelled') return null;
  const base = policy(app.policy);
  if (!acceptedUse(base, app)) return null;
  const next = adjustedRule(base, change);
  const pools = budget(state, change.county);
  const periods = [];
  const usedNew = {};
  let headroom = {};
  for (const line of row.flow.months) {
    const year = line.month.slice(0, 4);
    const oldOffset = line.offset ?? 0;
    if (line.month < change.effective || line.month > base.end) {
      usedNew[year] = (usedNew[year] ?? 0) + oldOffset;
      continue;
    }
    if (!(year in headroom)) headroom[year] = (pools[year]?.available ?? 0);
    const { offset } = monthOffset(next, line, usedNew, headroom[year] + (usedNew[year] ?? 0));
    // 调低口径只让出额度：新贴息不得高于原签发贴息。
    const newOffset = Math.min(offset, oldOffset);
    usedNew[line.month.slice(0, 4)] = (usedNew[year] ?? 0) - offset + newOffset;
    if (newOffset !== oldOffset) {
      periods.push({ quote: row.id, month: line.month, year, oldOffset, newOffset,
        delta: newOffset - oldOffset, interest: line.interest, gross: line.gross,
        net: line.gross - newOffset, merchant: row.merchant });
    }
  }
  return periods.length ? { id: row.id, merchant: row.merchant, certificate: row.certificate, periods } : null;
}

function summarize(state, change, impact) {
  const flat = impact.flatMap(item => item.periods);
  const byYear = new Map();
  for (const line of flat) {
    const slot = byYear.get(line.year) ?? { year: line.year, oldOffset: 0, newOffset: 0, delta: 0 };
    slot.oldOffset += line.oldOffset;
    slot.newOffset += line.newOffset;
    slot.delta += line.delta;
    byYear.set(line.year, slot);
  }
  const pools = budget(state, change.county);
  const years = [...byYear.values()].sort((a, b) => a.year.localeCompare(b.year)).map(slot => {
    const room = pools[slot.year]?.available ?? 0;
    return { ...slot, ceiling: pools[slot.year]?.ceiling ?? 0, available: room,
      fitsPool: room + slot.delta >= 0 };
  });
  const first = flat.reduce((best, line) => line.month < best ? line.month : best, latest);
  return {
    firstMonth: flat.length ? first : null,
    quoteCount: impact.length,
    periodCount: flat.length,
    years,
    oldTotal: flat.reduce((sum, line) => sum + line.oldOffset, 0),
    newTotal: flat.reduce((sum, line) => sum + line.newOffset, 0),
    releasedTotal: flat.reduce((sum, line) => sum + Math.max(0, -line.delta), 0),
    fitsPool: years.every(slot => slot.fitsPool),
  };
}

// 调整预览：不写入账册，只给出受影响凭据、逐期变化和年度来源。
export function previewAdjustment(state, raw) {
  const change = adjustmentInput(raw);
  const base = policy(change.policy);
  must(!sameRule(base, change), 'adjustment', '新口径与现行政策一致，无需调整');
  must(!(state.adjustments ?? []).some(item => item.request.county === change.county &&
    item.request.policy === change.policy), 'adjustment', '该县域口径已有调整安排', 409);
  const impact = state.quotes.map(row => quoteImpact(state, row, change)).filter(Boolean);
  const summary = summarize(state, change, impact);
  const draft = digest({ request: change, revision: state.revision });
  return { request: change, draft, summary, impact,
    policyTitle: base.title, countyTitle: county(change.county).title };
}

export function adjustmentDigest(item) {
  return digest({ request: item.request, impact: item.impact, summary: item.summary });
}

// 一笔凭据在已发布调整下的逐期依据：旧签发承诺与调整后待缴并列。
export function basisRows(state, row) {
  const app = row.flow.app;
  const changes = (state.adjustments ?? []).filter(item => item.status === 'published' &&
    item.request.county === app.county && item.request.policy === app.policy);
  const lookup = new Map();
  for (const item of changes) {
    for (const affected of item.impact) {
      if (affected.id !== row.id) continue;
      for (const period of affected.periods) lookup.set(period.month, { ...period, adjustment: item.id });
    }
  }
  return row.flow.months.map(line => {
    const found = lookup.get(line.month);
    return { month: line.month, interest: line.interest, gross: line.gross,
      issuedOffset: line.offset ?? 0, issuedNet: line.net,
      adjusted: found ? { offset: found.newOffset, net: found.net, adjustment: found.adjustment,
        delta: found.delta } : null };
  });
}

export function operatorName(value) {
  return label(value, 28, '经办人');
}

function publicView(item) {
  return { id: item.id, status: item.status, at: item.at, revision: item.revision,
    request: item.request, summary: item.summary, operator: item.operator,
    published: item.published, seal: item.seal, draft: item.draft, baseRevision: item.baseRevision };
}

export function listAdjustments(state, region) {
  must(!region || county(region), 'county', '县域无效');
  const rows = (state.adjustments ?? [])
    .filter(item => !region || item.request.county === region)
    .map(publicView)
    .toReversed();
  return { revision: state.revision, rows };
}

export function atId(state, id) {
  int(id, 1, 999999, '调整编号');
  const item = state.adjustments[id - 1];
  must(item && item.id === id, 'adjustment', '找不到这份调整', 404);
  return item;
}

// 待发布/已发布调整工作区：概况与发布状态可读，逐期依据按需再取。
export function adjustmentView(state, id) {
  const item = atId(state, id);
  return { ...publicView(item),
    countyTitle: county(item.request.county).title,
    policyTitle: policy(item.request.policy).title,
    impact: item.impact.map(({ id: quote, merchant, certificate, periods }) =>
      ({ id: quote, merchant, certificate, periodCount: periods.length,
        firstMonth: periods.reduce((best, line) => line.month < best ? line.month : best, latest) })) };
}

export function adjustmentBasis(state, id, quoteId) {
  const item = atId(state, id);
  const affected = item.impact.find(row => row.id === quoteId);
  must(affected, 'adjustment', '该凭据不在本次发布范围', 404);
  return { id: item.id, status: item.status, effective: item.request.effective,
    quote: { id: affected.id, merchant: affected.merchant, certificate: affected.certificate },
    periods: affected.periods };
}
