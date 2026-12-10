import { cells, h, label, money, table } from './widgets.js';

const vars = [
  ['cash', '首期前可用现金（元）', 20000],
  ['sales', '常月经营回款（元）', 48000],
  ['expense', '每月经营支出（元）', 35000],
  ['lowSales', '淡季回款（元）', 31000],
];

function chart(data, index) {
  const { withSubsidy, without, total } = data;
  const row = index === 0 ? '主方案' : '备选方案';
  return h('section', { class: 'card', 'data-cash': row },
    h('h3', {}, row),
    h('p', {}, '含贴息首个缺口 ' + (withSubsidy.firstGap ?? '无') + ' · 最大缺口 ' + money(withSubsidy.reserveNeeded)),
    h('p', {}, '未贴息首个缺口 ' + (without.firstGap ?? '无') + ' · 最大缺口 ' + money(without.reserveNeeded)),
    h('p', {}, '净融资成本 ' + money(total)),
    table(['月份', '经营回款', '经营支出', '含贴息现金', '未贴息现金'],
      withSubsidy.months.map((item, n) => cells({ 'data-cash-month': item.month },
        [item.month + (item.low ? ' · 淡季' : ''), money(item.receipts), money(item.expense),
          money(item.balance), money(without.months[n].balance)]))));
}

export function cashPanel(result, preview, live, report) {
  const values = Object.fromEntries(vars.map(([key, , value]) => [key,
    h('input', { type: 'number', min: 0, max: 2000000, required: true, value })]));
  const seasons = h('input', { value: '1,2', maxlength: 30, pattern: '[0-9, ]*' });
  const button = h('button', { type: 'submit' }, '试算淡旺季');
  const output = h('div', { class: 'stack', 'aria-live': 'polite' });
  const field = h('form', { onsubmit: async event => {
    event.preventDefault();
    button.disabled = true;
    const scenario = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, Number(value.value) * 100]));
    scenario.lowMonths = seasons.value.trim() ? seasons.value.split(',').map(Number) : [];
    try {
      const data = await preview('liquidity', {
        primary: result.primary.flow.app, alternative: result.alternative.flow.app, scenario,
      });
      if (!live() || !field.isConnected) return;
      if (data.stamps[0] !== result.primary.stamp || data.stamps[1] !== result.alternative.stamp) {
        output.replaceChildren(h('p', {}, '额度已变化，请重新对比融资安排。'));
        return;
      }
      output.replaceChildren(...data.cases.map(chart));
    } catch (error) {
      report(error.message, true);
    } finally {
      button.disabled = false;
    }
  } }, h('h3', {}, '淡旺季现金情景'), h('p', { class: 'muted' },
    '起始现金以采购完成后账面可用余额为准。试算将经营回款与计划还款放在同一月份。'),
  h('div', { class: 'pair' }, vars.map(([key, caption]) => label(caption, values[key]))),
  label('淡季月份（逗号分隔）', seasons), button);
  return h('section', { class: 'stack' }, field, output);
}
