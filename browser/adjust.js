import { cells, h, head, label, link, money, ratio, statusNames, table } from './widgets.js';

const useTitle = { upgrade: '门店设备更新', opening: '新开门店', seasonal: '节令备货' };

export function metric(title, text, attrs = {}) {
  return h('div', { class: 'metric', ...attrs }, h('span', { class: 'metric-title' }, title),
    h('b', {}, text));
}

export function evidenceLink(id, year) {
  return h('a', { class: 'evidence-link', href: '/?' + new URLSearchParams({
    view: 'history', id: String(id), year }), 'data-evidence-link': String(id) }, '打开逐期依据');
}

function periodTable(periods) {
  return table(['付款月', '凭据', '原贴息', '调整后', '差额', '处理'],
    periods.map(p => cells({ 'data-adjust-month': p.month, 'data-cert': String(p.id),
      'data-locked': p.locked ? 'true' : null, 'data-changed': p.changed ? 'true' : null },
      [p.month, link('#' + p.id, { view: 'history', id: p.id, year: p.year }),
        money(p.old), money(p.next), money(p.delta),
        p.locked ? '已按旧额实际抵扣' : p.changed ? '按新比例待缴' : '金额不变'])));
}

function review(root, d, ctx, repaint) {
  const { year, submit, report } = ctx;
  const adj = d.adjustment;
  const impact = d.impact;
  const published = adj.status === 'published';
  const scope = impact.scope;
  const first = impact.firstPeriod ?? { month: impact.firstMonth, old: 0, next: 0 };
  const periods = impact.certificates.flatMap(c =>
    c.periods.map(p => ({ ...p, id: c.id, year })));
  const card = h('section', { class: 'card adjust-card', 'data-adjust-overview': '',
    'data-adjust-status': adj.status, 'data-adjust-id': String(adj.id),
    'data-first-month': impact.firstMonth, 'data-release': String(impact.release),
    'data-pool-available': String(d.pool.available),
    'data-projected-available': String(impact.projected.available) });
  card.append(
    h('div', { class: 'line adjust-head' },
      h('h2', {}, '调整单 #' + adj.id),
      h('span', { class: 'badge ' + adj.status, 'data-badge': '' }, published ? '已发布' : '待发布')),
    h('p', { class: 'muted', 'data-scope': '' },
      d.title + ' · ' + year + ' 财年 · ' + scope.policyTitle + ' / ' + (useTitle[scope.use] ?? scope.use) +
      ' · 实际生效 ' + scope.effective + ' · 贴息比例 ' + ratio(scope.oldRate) + ' → ' + ratio(scope.rate)),
    h('div', { class: 'impact-grid' },
      metric('受影响首个付款月', impact.firstMonth, { 'data-first-month-value': '' }),
      metric('首期旧贴息', money(first.old), { 'data-first-old': String(first.old) }),
      metric('首期调整后', money(first.next), { 'data-first-new': String(first.next) }),
      metric('让出未来额度（年度来源）', money(impact.release), { 'data-release-value': '' }),
      metric('年度来源账册', d.title + ' · ' + year, { 'data-source': '' }),
      metric('当前可用额度', money(d.pool.available), { 'data-pool-value': '' }),
      metric('发布后可用额度', money(impact.projected.available), { 'data-projected-value': '' })),
    h('h3', {}, '本年度受影响期次概况（' + periods.length + ' 期）'),
    periodTable(periods),
    h('h3', {}, '涉及的已有安排（整笔冻结凭据）'),
    h('div', { class: 'stack' }, impact.certificates.map(c =>
      h('div', { class: 'line certificate-line', 'data-certificate-scope': String(c.id) },
        h('span', {}, '#' + c.id + ' · ' + c.merchant + ' · ' + statusNames[c.status] +
          (c.lockedMonths.length ? ' · 已实际抵扣 ' + c.lockedMonths.length + ' 期' : '')),
        evidenceLink(c.id, year)))));
  if (!published) {
    const operator = h('input', { maxlength: 28, required: true, autocomplete: 'off' });
    const note = h('input', { maxlength: 140, autocomplete: 'off' });
    const button = h('button', { type: 'submit', 'data-publish': '' }, '核对无误，确认发布');
    const form = h('form', { class: 'publish-form', onsubmit: async event => {
      event.preventDefault();
      button.disabled = true;
      try {
        const saved = await submit('publish-adjust',
          { id: adj.id, operator: operator.value, note: note.value });
        repaint({ ...d, adjustment: saved.result.adjustment, impact: saved.result.impact,
          pool: saved.result.pools });
        report('调整单 #' + adj.id + ' 已发布：新申请自 ' + scope.effective + ' 起按 ' +
          ratio(scope.rate) + ' 办理。');
      } catch (error) {
        report(error.message, true);
        button.disabled = false;
      }
    } },
      h('div', { class: 'pair' }, label('经办人', operator), label('办理说明（可选）', note)), button);
    card.append(h('div', { class: 'publish-zone' }, h('h3', {}, '经办人发布确认'),
      h('p', { class: 'muted' }, '发布前可打开逐期依据核对；发布在年度账册事务内完成，预览后补记的旧条件扣抵不会重复释放。'),
      form));
  } else {
    card.append(h('section', { class: 'published-receipt', 'data-published-receipt': '' },
      h('h3', {}, '发布完成'),
      h('p', {}, adj.publishedBy + ' · ' + adj.publishedAt + (adj.note ? ' · ' + adj.note : '')),
      h('nav', {}, evidenceLink(impact.firstCertificateId ?? impact.certificates[0]?.id ?? 1, year),
        link('返回县年度账册', { view: 'treasury', county: ctx.county, year }))));
  }
  root.replaceChildren(card);
}

export async function render(ctx) {
  const { query, read, report } = ctx;
  const county = query.get('county') ?? 'brook';
  const year = query.get('year') ?? '2028';
  const id = query.get('id') ?? '';
  const root = h('div', { class: 'adjust-root', 'data-adjust-root': '' });
  const page = [head('贴息比例调整工作区',
    '同一财年内调整后续月份比例：经办人确认发布后才对新申请生效；已实际抵扣的期次与原签发内容保持可核对。'), root];
  const repaint = next => {
    if (next.adjustment) review(root, next, { ...ctx, county, year }, repaint);
    else void import('./adjust-builder.js').then(({ paintBuilder }) =>
      paintBuilder(root, next, { ...ctx, county, year }, repaint));
  };
  try {
    const data = await read('adjustment', { county, year, id });
    if (data.adjustment) review(root, data, { ...ctx, county, year }, repaint);
    else {
      const directory = await read('directory');
      const { paintBuilder } = await import('./adjust-builder.js');
      paintBuilder(root, { ...data, directory }, { ...ctx, county, year }, repaint);
    }
  } catch (error) {
    root.replaceChildren(h('section', { class: 'card' },
      h('p', { class: 'warning', role: 'alert' }, error.message),
      link('返回县年度账册', { view: 'treasury', county, year })));
  }
  return page;
}
