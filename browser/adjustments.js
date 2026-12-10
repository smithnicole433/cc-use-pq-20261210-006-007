import { cells, h, head, label, link, money, pick, table } from './widgets.js';
import { render as workspace } from './adjust.js';

const statusText = { draft: '待发布', published: '已发布' };

function draftForm(directory, query, preview, submit, go, live, report) {
  const countyId = query.get('county') ?? directory.counties[0].id;
  const policyId = query.get('policy') ?? directory.policies[0].id;
  const county = pick('county', directory.counties.map(row => [row.id, row.title]), countyId);
  const policy = pick('policy', directory.policies.map(row => [row.id, row.title]), policyId);
  const effective = h('input', { type: 'month', min: '2027-01', max: '2029-12', value: '2028-01', required: true });
  const rate = h('input', { type: 'number', min: '0', max: '100', step: '0.01', value: '42', required: true });
  const monthlyCap = h('input', { type: 'number', min: '0', max: '100000', step: '1', value: '210', required: true });
  const annualCap = h('input', { type: 'number', min: '0', max: '1000000', step: '1', value: '1260', required: true });
  const output = h('div', { class: 'stack', 'aria-live': 'polite' });
  const check = h('button', { type: 'submit' }, '核对发布范围');
  const form = h('form', { onsubmit: async event => {
    event.preventDefault();
    check.disabled = true;
    const data = { county: county.value, policy: policy.value, effective: effective.value,
      monthlyRate: Math.round(Number(rate.value) * 100),
      monthlyCap: Math.round(Number(monthlyCap.value) * 100),
      annualCap: Math.round(Number(annualCap.value) * 100) };
    try {
      const result = await preview('adjustment-preview', data);
      if (!live()) return;
      output.replaceChildren(previewCard(result, submit, go, report));
      performance.mark('adjustment:previewed');
    } catch (error) {
      report(error.message, true);
    } finally {
      check.disabled = false;
    }
  } }, h('h2', {}, '新建贴息调整'),
    h('p', { class: 'muted' }, '调整在经办人确认发布前不对新申请生效；已实际抵扣的月份保持原签发。'),
    h('div', { class: 'pair' }, label('县域', county), label('贴息口径', policy)),
    label('生效月份', effective),
    h('div', { class: 'pair' }, label('新月贴息比例（%）', rate), label('新月度上限（元）', monthlyCap)),
    label('新年度上限（元）', annualCap), check);
  return h('section', { class: 'card' }, form, output);
}

function previewCard(result, submit, go, report) {
  const s = result.summary;
  const years = table(['年度', '原贴息', '调整后', '差额', '可用额度'], s.years.map(row =>
    cells({ 'data-year': row.year }, [row.year, money(row.oldOffset), money(row.newOffset),
      money(row.delta), money(row.available)])));
  const operator = h('input', { maxlength: 28, required: true });
  const save = h('button', { type: 'submit' }, '保存为待发布调整');
  const form = h('form', { onsubmit: async event => {
    event.preventDefault();
    save.disabled = true;
    try {
      const saved = await submit('adjustment-draft',
        { data: result.request, operator: operator.value });
      go({ view: 'adjust', id: saved.result.id });
    } catch (error) {
      report(error.message, true);
      save.disabled = false;
    }
  } }, label('经办人', operator), save);
  return h('div', { class: 'stack', 'data-preview': result.draft },
    h('h3', {}, result.countyTitle + ' · ' + result.policyTitle),
    h('p', { 'data-first-month': s.firstMonth ?? '' }, '受影响首个付款月：' + (s.firstMonth ?? '无')),
    h('p', {}, '凭据 ' + s.quoteCount + ' 笔 · 期次 ' + s.periodCount +
      ' · 让出额度 ' + money(s.releasedTotal)),
    years, form);
}

function listCard(rows) {
  return h('section', { class: 'card', 'data-adjustments': rows.length },
    h('h2', {}, '调整安排'),
    rows.length ? table(['编号', '县域口径', '生效月', '状态', '首个付款月', '让出额度', '工作区'],
      rows.map(row => cells({ 'data-case': row.id, 'data-status': row.status },
        [row.id, row.request.county + ' / ' + row.request.policy, row.request.effective,
          statusText[row.status], row.summary.firstMonth ?? '无', money(row.summary.releasedTotal),
          link('打开调整 #' + row.id, { view: 'adjust', id: row.id })]))) :
      h('p', {}, '暂无调整安排。'));
}

export async function render(ctx) {
  const { query, read, preview, submit, go, live, report } = ctx;
  if (query.get('id')) return workspace(ctx);
  const [directory, ledger] = await Promise.all([read('directory'), read('adjustments', {})]);
  return [head('贴息调整', '同财年内后续月份贴息比例调整的预览、核对与发布。'),
    draftForm(directory, query, preview, submit, go, live, report), listCard(ledger.rows)];
}
