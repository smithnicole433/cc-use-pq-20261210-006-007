import { cells, h, head, label, link, money, table } from './widgets.js';

const statusText = { draft: '待发布', published: '已发布' };

function rateText(value) {
  return (value / 100).toFixed(2) + '%';
}

function summaryCard(view) {
  const s = view.summary;
  const years = table(['年度来源', '原签发贴息', '调整后贴息', '差额', '发布前可用', '额度是否充足'],
    s.years.map(row => cells({ 'data-year': row.year, 'data-fits': row.fitsPool ? 'yes' : 'no' },
      [row.year + ' 年', money(row.oldOffset), money(row.newOffset), money(row.delta),
        money(row.available), row.fitsPool ? '充足' : '不足'])));
  return h('section', { class: 'card', 'data-summary': view.id, 'data-first-month': s.firstMonth ?? '',
    'data-released': s.releasedTotal, 'data-fits': s.fitsPool ? 'yes' : 'no' },
    h('h2', {}, '受影响概况'),
    h('p', { 'data-first': s.firstMonth ?? '' }, '受影响的首个付款月：' + (s.firstMonth ?? '无')),
    h('p', {}, '涉及凭据 ' + s.quoteCount + ' 笔 · 未来期次 ' + s.periodCount + ' 期'),
    h('p', {}, '原签发贴息合计 ' + money(s.oldTotal) + ' · 调整后合计 ' + money(s.newTotal) +
      ' · 政策调低让出 ' + money(s.releasedTotal)),
    years);
}

function ruleCard(view) {
  const req = view.request;
  return h('section', { class: 'card' },
    h('h2', {}, view.countyTitle + ' · ' + view.policyTitle),
    h('p', {}, '状态：' + statusText[view.status] + ' · 生效月份 ' + req.effective),
    h('p', {}, '新月贴息比例 ' + rateText(req.monthlyRate) + ' · 新月度上限 ' + money(req.monthlyCap) +
      ' · 新年度上限 ' + money(req.annualCap)),
    h('p', { class: 'muted' }, '经办人 ' + view.operator + ' · 预览修订 ' + view.baseRevision +
      (view.published ? ' · 发布于 ' + view.published.at + ' · ' + view.published.operator : '')));
}

function impactSection(view, read, report) {
  const body = h('div', { class: 'stack' });
  for (const affected of view.impact) {
    const detail = h('div', { hidden: true, 'data-basis': affected.id });
    const toggle = h('button', { type: 'button', 'aria-expanded': 'false' }, '打开逐期依据 #' + affected.id);
    let opened = false;
    toggle.addEventListener('click', async () => {
      toggle.disabled = true;
      try {
        if (!opened) {
          const data = await read('adjustment', { id: view.id, quote: affected.id });
          detail.append(table(['付款月', '原签发贴息', '调整后贴息', '差额', '调整后净还款'],
            data.periods.map(row => cells({ 'data-period': row.month, 'data-delta': row.delta },
              [row.month, money(row.oldOffset), money(row.newOffset), money(row.delta), money(row.net)]))));
          opened = true;
        }
        detail.hidden = !detail.hidden;
        toggle.setAttribute('aria-expanded', String(!detail.hidden));
        toggle.textContent = (detail.hidden ? '打开' : '收起') + '逐期依据 #' + affected.id;
        performance.mark('adjustment:basis-' + affected.id);
      } catch (error) {
        report(error.message, true);
      } finally {
        toggle.disabled = false;
      }
    });
    body.append(h('section', { class: 'card', 'data-quote': affected.id },
      h('h3', {}, '#' + affected.id + ' ' + affected.merchant),
      h('p', { class: 'muted hash' }, affected.certificate),
      h('p', {}, '首个受影响月 ' + affected.firstMonth + ' · 调整期次 ' + affected.periodCount),
      h('nav', {}, toggle, link('打开原凭据', { view: 'history', id: affected.id })), detail));
  }
  return h('section', { class: 'card' }, h('h2', {}, '发布范围（' + view.impact.length + ' 笔凭据）'),
    view.impact.length ? body : h('p', {}, '当前没有受影响的已签发凭据。'));
}

function publishCard(view, submit, refresh, report) {
  if (view.status === 'published') {
    return h('section', { class: 'card', 'data-published': view.id },
      h('h2', {}, '发布状态'),
      h('p', {}, '已于 ' + view.published.at + ' 由 ' + view.published.operator + ' 发布，新申请按新口径办理。'));
  }
  const operator = h('input', { maxlength: 28, required: true, value: view.operator });
  const republish = h('button', { type: 'submit' }, '确认发布');
  const recheck = h('button', { type: 'button' }, '重新核对发布范围');
  recheck.addEventListener('click', async () => {
    recheck.disabled = true;
    try {
      await submit('adjustment-refresh', { id: view.id });
      refresh();
    } catch (error) {
      report(error.message, true);
      recheck.disabled = false;
    }
  });
  const form = h('form', { onsubmit: async event => {
    event.preventDefault();
    republish.disabled = true;
    try {
      await submit('adjustment-publish', { id: view.id, draft: view.draft, operator: operator.value });
      refresh();
    } catch (error) {
      report(error.message, true);
      republish.disabled = false;
    }
  } }, label('发布经办人', operator),
    h('p', { class: 'muted' }, '仅当预览后没有新的实际扣抵入账时才能发布；否则请先重新核对。'),
    h('div', { class: 'line' }, republish, recheck));
  return h('section', { class: 'card', 'data-draft': view.id }, h('h2', {}, '办理发布'), form);
}

export async function render({ query, read, submit, report, refresh }) {
  const id = query.get('id');
  const view = await read('adjustment', { id });
  return [head('贴息调整工作区', '从县域年度账册进入。已抵扣月份与原签发内容保持可核对。'),
    ruleCard(view), summaryCard(view), impactSection(view, read, report), publishCard(view, submit, refresh, report),
    h('nav', {}, link('返回年度额度账册', { view: 'treasury', county: view.request.county,
      year: view.summary.years[0]?.year ?? '2027' }))];
}
