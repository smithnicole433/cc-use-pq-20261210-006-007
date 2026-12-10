import { cells, h, head, label, link, money, pick, rate, reasons, statusNames, table } from './widgets.js';

function reviewBook(row, submit, report, refresh) {
  const operator = h('input', { maxlength: 28, required: true });
  const note = h('input', { maxlength: 140, required: true });
  const type = pick('status', [['confirmed', '确认留档'], ['cancelled', '释放额度']], 'confirmed');
  const confirm = h('button', { type: 'submit' }, '办理预留');
  const form = h('form', { onsubmit: async event => {
    event.preventDefault();
    confirm.disabled = true;
    try {
      await submit('conclude', { id: row.id, certificate: row.certificate, status: type.value,
        operator: operator.value, note: note.value });
      refresh();
    } catch (error) {
      report(error.message, true);
      confirm.disabled = false;
    }
  } }, label('办理结果', type), label('复核人', operator), label('办理说明', note), confirm);
  return form;
}

function accounting(row) {
  return h('section', { class: 'card', 'data-certificate': row.certificate, 'data-state': row.status },
    h('h2', {}, '冻结测算 #' + row.id),
    h('p', {}, statusNames[row.status] + ' · ' + row.merchant + ' · ' + row.operator + ' · ' + row.at),
    h('p', {}, '到手 ' + money(row.total.cashIn) + ' · 贴息 ' + money(row.total.offset)),
    h('p', {}, '净融资成本 ' + money(row.total.cost) + ' · 含贴息年化 ' + rate(row.annual.net) +
      ' · 未贴息年化 ' + rate(row.annual.gross)),
    row.outcome ? h('p', {}, row.outcome.operator + ' · ' + row.outcome.note) : null,
    h('p', { class: 'hash' }, row.certificate),
    h('nav', {},
      h('a', { download: true, href: '/api/csv?id=' + row.id }, '下载逐月 CSV'),
      link('查看还款曲线', { view: 'chart', id: row.id })));
}

export async function render({ query, read, submit, report, refresh }) {
  const args = { id: query.get('id'), year: query.get('year') ?? '' };
  const row = await read('statement', args);
  const focus = query.get('at');
  const basis = new Map(row.basis.map(line => [line.month, line]));
  const parts = row.months.map(month => {
    const change = basis.get(month.month)?.adjusted;
    return cells({ 'data-month': month.month,
      'data-focus': month.month === focus ? 'true' : null,
      'data-basis': change ? 'adjusted' : 'issued' },
      [month.month, money(month.principal), money(month.interest), money(month.servicing),
        money(month.offset), money(month.net), money(month.balance),
        change ? money(change.net) + '（调整 ' + money(change.delta) + '）' : '按原签发抵扣']);
  });
  const adjusted = row.basis.filter(line => line.adjusted);
  const adjustedTotal = adjusted.reduce((sum, line) => sum + line.adjusted.delta, 0);
  const adjustmentCard = adjusted.length ? h('section', { class: 'card',
    'data-adjusted-periods': adjusted.length, 'data-adjusted-delta': adjustedTotal },
    h('h2', {}, '调整后待缴期次'),
    h('p', {}, '以下期次尚未按旧贴息实际抵扣，自政策生效月起按新金额缴款；原签发承诺仍逐期保留在下表。'),
    table(['付款月', '原签发净还款', '调整后净还款', '贴息差额'], adjusted.map(line =>
      cells({ 'data-adjusted-month': line.month }, [line.month, money(line.issuedNet),
        money(line.adjusted.net), money(line.adjusted.delta)])))) : null;
  return [head('测算凭据', '逐月明细按预留发生时的条件保存，已抵扣期次可与原签发核对。'),
    h('div', { class: 'columns' }, accounting(row), row.status === 'reserved' ? reviewBook(row, submit, report, refresh) : null),
    adjustmentCard,
    h('section', { class: 'card' }, h('h2', {}, '年度还款汇总'), table(['年度', '期数', '本金', '利息',
      '服务费', '贴息', '净还款'], row.fiscal.map(item => cells({ 'data-year': item.year }, [
      link(item.year, { view: 'history', id: row.id, year: item.year }),
      item.periods, money(item.principal), money(item.interest), money(item.service), money(item.offset), money(item.net),
    ])))),
    h('section', { class: 'card' }, h('h2', {}, '贴息归因'),
      table(['原因', '期数', '净还款', '贴息'], row.reasons.map(item =>
        cells({ 'data-reason': item.reason }, [reasons[item.reason], item.periods, money(item.paid), money(item.offset)])))),
    h('section', { class: 'card' }, h('h2', {}, '还款明细'),
      h('nav', { 'aria-label': '明细年度' }, link('所有期次', { view: 'history', id: row.id }),
        row.years.map(year => link(year + ' 年', { view: 'history', id: row.id, year }))),
      parts.length ? table(['月份', '本金', '利息', '服务费', '贴息', '净还款', '剩余本金', '调整依据'], parts) :
      h('p', {}, '所选年度没有还款。'))];
}
