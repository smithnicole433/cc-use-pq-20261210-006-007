import { county, policy } from '../terms/catalog.js';
import { int, label, month, must, rounded } from '../terms/checks.js';
import { budget } from './subsidy.js';

// 贴息比例以万分之一记（4200 即 42.00%）。调整单只覆盖同一县域、同一财年、
// 同一贴息口径与用途下、生效月份起的未抵扣期次。

export function scopeKey(item) {
  return [item.county, item.year, item.policy, item.use].join('|');
}

export function adjustmentInput(raw, withOperator = false) {
  must(raw && typeof raw === 'object' && !Array.isArray(raw), 'adjust', '调整信息不完整');
  const region = county(raw.county);
  must(region, 'county', '请选择县域');
  must(typeof raw.year === 'string' && /^20\d\d$/.test(raw.year), 'year', '财年年份无效');
  must(Object.hasOwn(region.annual, raw.year), 'period', '该县域没有这个财年的年度账册', 404);
  const rule = policy(raw.policy);
  must(rule, 'policy', '请选择贴息口径');
  must(typeof raw.use === 'string' && rule.uses.includes(raw.use), 'use', '用途不在该贴息口径的范围内');
  const effective = month(raw.effective);
  must(effective.startsWith(raw.year + '-'), 'effective', '生效月份必须位于所选财年内');
  const rate = int(raw.rate, 0, 10000, '新贴息比例');
  const data = { county: region.id, year: raw.year, policy: rule.id, use: raw.use, effective, rate };
  if (withOperator) data.operator = label(raw.operator, 28, '经办人');
  return data;
}

// 已发布且范围匹配的调整单（不校验生效月，生效边界由逐期计算处理）。
export function publishedAdjustment(state, app, year) {
  let found = null;
  for (const adj of state.adjustments ?? []) {
    if (adj.status !== 'published') continue;
    if (adj.county !== app.county || adj.year !== year) continue;
    if (adj.policy !== app.policy || adj.use !== app.use) continue;
    if (!found || adj.id > found.id) found = adj;
  }
  return found;
}

// 新申请测算时按具体付款月取适用比例：发布前的月份仍用原口径。
export function rateAtMonth(state, app, paymentMonth) {
  const rule = policy(app.policy);
  const adj = publishedAdjustment(state, app, paymentMonth.slice(0, 4));
  if (adj && paymentMonth >= adj.effective) return adj.rate;
  return rule.monthlyRate;
}

function eligibleLine(row, line, rule) {
  const accepted = rule.uses.includes(row.flow.app.use) && row.flow.app.term >= rule.minTerm;
  return accepted && line.month <= rule.end;
}

// 对一张老凭据在某个财年内的期次重算。已实际登记扣抵的月份永久锁定旧额；
// 生效月之前保持原签发金额；生效月起按新比例并沿用单笔/年度上限顺序。
export function repriceYear(row, adj, year) {
  const rule = policy(adj.policy);
  const lines = row.flow.months.filter(line => line.month.startsWith(year + '-'));
  let used = 0;
  for (const line of lines) {
    if (line.month < adj.effective) used += line.offset;
  }
  return lines.map(line => {
    const deduction = row.deductions?.[line.month];
    const old = line.offset;
    if (deduction) {
      return { month: line.month, old, next: deduction.offset, delta: old - deduction.offset,
        locked: true, settledAt: deduction.at, operator: deduction.operator };
    }
    if (line.month < adj.effective) {
      return { month: line.month, old, next: old, delta: 0, changed: false };
    }
    let next = old;
    if (eligibleLine(row, line, rule)) {
      const potential = rounded(line.interest, adj.rate, 10000);
      const cap = Math.min(potential, rule.monthlyCap, rule.annualCap - used);
      next = Math.max(0, cap);
      used += next;
    }
    return { month: line.month, old, next, delta: old - next, changed: next !== old };
  });
}

// 凭据当前有效的逐期贴息：预算归集与店主核对共用同一口径。
// 发布后才签发的新凭据已按新规则冻结，直接沿用原金额，避免重复叠加。
export function effectiveMonths(row, state) {
  const result = new Map();
  for (const line of row.flow.months) {
    result.set(line.month, { offset: line.offset, settled: false, adjusted: false });
  }
  for (const [month, deduction] of Object.entries(row.deductions ?? {})) {
    result.set(month, { offset: deduction.offset, settled: true, adjusted: false,
      settledAt: deduction.at, operator: deduction.operator });
  }
  const years = [...new Set(row.flow.months.map(line => line.month.slice(0, 4)))];
  for (const year of years) {
    const adj = publishedAdjustment(state, row.flow.app, year);
    if (!adj || row.revision >= adj.publishRevision) continue;
    for (const period of repriceYear(row, adj, year)) {
      if (period.locked) {
        result.set(period.month, { offset: period.next, settled: true, adjusted: false,
          settledAt: period.settledAt, operator: period.operator });
      } else if (period.changed) {
        result.set(period.month, { offset: period.next, settled: false, adjusted: true });
      }
    }
  }
  return result;
}

function compactPeriod(period) {
  return { month: period.month, old: period.old, next: period.next, delta: period.delta,
    locked: !!period.locked, changed: !!period.changed,
    ...(period.settledAt ? { settledAt: period.settledAt } : {}) };
}

// 调整影响概况：只汇总对应县域、用途、财年范围内未取消的凭据。
export function buildImpact(state, params) {
  const adj = { id: params.id ?? 0, status: params.status ?? 'draft', ...params };
  const region = county(adj.county);
  const pool = budget(state, adj.county)[adj.year];
  const certificates = state.quotes
    .filter(row => row.flow.app.county === adj.county && row.flow.app.policy === adj.policy &&
      row.flow.app.use === adj.use && row.status !== 'cancelled')
    .map(row => {
      const periods = repriceYear(row, adj, adj.year);
      const segment = periods.filter(period => period.month >= adj.effective);
      if (!segment.length) return null;
      const oldAmount = segment.reduce((sum, p) => sum + p.old, 0);
      const newAmount = segment.reduce((sum, p) => sum + p.next, 0);
      const first = segment[0];
      return {
        id: row.id, merchant: row.merchant, status: row.status, revision: row.revision,
        firstMonth: first.month,
        firstPeriod: compactPeriod(first),
        changedMonth: segment.find(p => p.changed)?.month ?? null,
        oldAmount, newAmount, release: oldAmount - newAmount,
        lockedMonths: segment.filter(p => p.locked).map(p => p.month),
        periods: segment.map(compactPeriod),
      };
    })
    .filter(Boolean);
  const oldAmount = certificates.reduce((sum, c) => sum + c.oldAmount, 0);
  const newAmount = certificates.reduce((sum, c) => sum + c.newAmount, 0);
  const firstMonth = certificates.map(c => c.firstMonth).sort()[0] ?? adj.effective;
  const firstCertificate = certificates.find(c => c.firstMonth === firstMonth) ?? null;
  const release = oldAmount - newAmount;
  return {
    scope: { county: adj.county, title: region.title, year: adj.year, policy: adj.policy,
      use: adj.use, effective: adj.effective, rate: adj.rate,
      oldRate: policy(adj.policy).monthlyRate, policyTitle: policy(adj.policy).title },
    firstMonth,
    firstPeriod: firstCertificate?.firstPeriod ?? null,
    firstCertificateId: firstCertificate?.id ?? null,
    certificates,
    oldAmount, newAmount, release,
    pool,
    projected: { ...pool, available: pool.available + release },
    revision: state.revision,
  };
}

export function previewAdjustment(state, raw) {
  return buildImpact(state, adjustmentInput(raw));
}

export function adjustmentWorkspace(state, query) {
  const region = county(query.county);
  must(region, 'county', '县域无效');
  must(typeof query.year === 'string' && /^20\d\d$/.test(query.year), 'year', '年份无效');
  must(Object.hasOwn(region.annual, query.year), 'period', '找不到该县域年度', 404);
  const list = (state.adjustments ?? []).filter(a => a.county === query.county && a.year === query.year);
  let adj = null;
  if (query.id) {
    adj = list.find(a => String(a.id) === String(query.id)) ?? null;
    must(adj, 'adjust', '调整单不存在', 404);
  } else {
    adj = [...list].reverse().find(a => a.status === 'draft') ?? list[list.length - 1] ?? null;
  }
  const impact = adj ?
    (adj.status === 'published' && adj.impact ? adj.impact : buildImpact(state, adj)) : null;
  return { revision: state.revision, county: query.county, year: query.year,
    title: region.title, pool: budget(state, query.county)[query.year],
    adjustment: adj ? {
      id: adj.id, county: adj.county, year: adj.year, policy: adj.policy, use: adj.use,
      effective: adj.effective, rate: adj.rate, status: adj.status, at: adj.at,
      operator: adj.operator, publishedAt: adj.publishedAt ?? null,
      publishedBy: adj.publishedBy ?? null, note: adj.note ?? '',
      publishRevision: adj.publishRevision ?? null,
    } : null,
    impact,
    counts: { drafts: list.filter(a => a.status === 'draft').length,
      published: list.filter(a => a.status === 'published').length } };
}

// ---- 账册办理动作（经 journal.perform 事务提交） ----

export function createAdjustment(state, raw, at) {
  const params = adjustmentInput(raw, true);
  state.adjustments ??= [];
  const key = scopeKey(params);
  must(!state.adjustments.some(a => scopeKey(a) === key && a.status === 'draft'),
    'adjust-state', '该范围已有待发布调整，请直接打开核对', 409);
  must(!state.adjustments.some(a => scopeKey(a) === key && a.status === 'published'),
    'adjust-state', '该范围本财年已发布过调整', 409);
  const adjustment = { id: state.adjustments.length + 1, ...params,
    status: 'draft', at, operator: params.operator, revision: state.revision + 1,
    publishedAt: null, publishedBy: null, note: '', publishRevision: null, impact: null };
  state.adjustments.push(adjustment);
  return { adjustment: publicAdjustment(adjustment), impact: buildImpact(state, adjustment) };
}

export function publishAdjustment(state, raw, at) {
  const id = int(raw.id, 1, 999999, '调整单编号');
  state.adjustments ??= [];
  const adjustment = state.adjustments.find(a => a.id === id);
  must(adjustment, 'adjust', '调整单不存在', 404);
  must(adjustment.status === 'draft', 'adjust-state', '这份调整已经发布', 409);
  const operator = label(raw.operator, 28, '经办人');
  const note = raw.note ? label(raw.note, 140, '办理说明') : '';
  // 发布瞬间按当前账册重新核算：预览后才补记的旧条件扣抵会锁定旧额，
  // 其差额不再计入释放，避免同一笔额度重复归还。
  const impact = buildImpact(state, adjustment);
  must(impact.projected.available >= 0, 'pool', '发布后年度额度将超出预算，请调低比例或缩小范围', 409);
  adjustment.status = 'published';
  adjustment.publishedAt = at;
  adjustment.publishedBy = operator;
  adjustment.note = note;
  adjustment.publishRevision = state.revision + 1;
  adjustment.impact = impact;
  return { adjustment: publicAdjustment(adjustment), impact,
    pools: budget(state, adjustment.county)[adjustment.year] };
}

export function recordDeduction(state, raw, at) {
  const id = int(raw.id, 1, 999999, '测算编号');
  const row = state.quotes[id - 1];
  must(row && row.id === id, 'quote', '不存在这个已预留的测算', 404);
  const paymentMonth = month(raw.month);
  const line = row.flow.months.find(item => item.month === paymentMonth);
  must(line, 'month', '该凭据没有这个付款期次');
  must(row.status !== 'cancelled', 'status', '已释放凭据不能登记实际扣抵', 409);
  row.deductions ??= {};
  must(!row.deductions[paymentMonth], 'deduct', '该期次已登记实际扣抵，不能重复记入', 409);
  const operator = label(raw.operator, 28, '登记人');
  // 扣抵金额固定取原签发时冻结的旧贴息，不受之后调整影响。
  const deduction = { at, revision: state.revision + 1, operator, offset: line.offset };
  row.deductions[paymentMonth] = deduction;
  return { id: row.id, merchant: row.merchant, month: paymentMonth,
    certificate: row.certificate, deduction };
}

function publicAdjustment(adj) {
  return { id: adj.id, county: adj.county, year: adj.year, policy: adj.policy, use: adj.use,
    effective: adj.effective, rate: adj.rate, status: adj.status, at: adj.at,
    operator: adj.operator, publishedAt: adj.publishedAt, publishedBy: adj.publishedBy,
    note: adj.note, publishRevision: adj.publishRevision };
}
