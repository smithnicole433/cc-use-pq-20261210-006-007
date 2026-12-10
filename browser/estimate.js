import { cashPanel } from './cash-panel.js';
import { cells, h, head, label, money, pick, rate, reasons, table } from './widgets.js';

function offer(name, data) {
  return h('section', { class: 'card', 'data-option': name },
    h('h3', {}, name),
    h('p', { 'data-offset': data.total.offset }, '贴息 ' + money(data.total.offset)),
    h('p', { 'data-cost': data.total.cost }, '净融资成本 ' + money(data.total.cost)),
    h('p', {}, '到手 ' + money(data.total.cashIn) + ' · 综合年化 ' + rate(data.annual.net)),
    h('p', {}, '开办费用 ' + money(data.total.charge) + ' · 服务费 ' + money(data.total.servicing)));
}

function previewRows(selected) {
  return table(['月份', '归本', '利息', '服务费', '贴息', '净还款', '贴息原因'],
    selected.flow.months.map(item => cells({ 'data-month': item.month },
      [item.month, money(item.principal), money(item.interest), money(item.servicing),
        money(item.offset), money(item.net), reasons[item.reason]])));
}

export async function render({ query, read, preview, submit, go, live, report }) {
  const data = await read('directory');
  const option = (name, rows, active) => pick(name, rows.map(row => [row.id, row.title]), active);
  const members = {
    county: option('county', data.counties, query.get('county')),
    product: option('product', data.products, 'evenly'),
    other: option('other', data.products, 'seasonal'),
    policy: option('policy', data.policies, 'reopen'),
    use: pick('use', Object.entries(data.uses), 'upgrade'),
    first: h('input', { type: 'month', value: '2027-11', min: '2027-01', max: '2028-12', required: true }),
    length: h('input', { type: 'number', value: 12, min: 3, max: 24, required: true }),
    yuan: h('input', { type: 'number', value: 60000, min: 10000, max: 120000, required: true }),
  };
  const info = h('div', { class: 'stack' });
  const compare = h('button', { type: 'submit' }, '对比两种安排');
  const form = h('form', { oninput: clear, onsubmit: measure },
    h('h2', {}, '填写模拟条件'),
    h('div', { class: 'pair' }, label('县域', members.county), label('用途', members.use)),
    h('div', { class: 'pair' }, label('首期', members.first), label('贷款月数', members.length)),
    label('借款金额（元）', members.yuan), label('贴息口径', members.policy),
    h('div', { class: 'pair' }, label('主方案', members.product), label('备选方案', members.other)), compare);
  let generation = 0;
  function clear() {
    generation++;
    info.replaceChildren();
    compare.disabled = false;
  }
  function application(product) {
    return { county: members.county.value, product, policy: members.policy.value,
      use: members.use.value, first: members.first.value,
      term: Number(members.length.value), amount: Number(members.yuan.value) * 100 };
  }
  async function measure(event) {
    event.preventDefault();
    const expected = ++generation;
    compare.disabled = true;
    info.replaceChildren(h('p', {}, '正在读取当前年度额度…'));
    report('');
    try {
      const result = await preview('compare', {
        primary: application(members.product.value), alternative: application(members.other.value),
      });
      if (!live() || expected !== generation) return;
      show(result);
    } catch (error) {
      if (expected === generation) report(error.message, true);
    } finally {
      if (expected === generation) compare.disabled = false;
    }
  }
  function show(result) {
    const choices = [result.primary, result.alternative];
    const index = pick('selected', [['0', '主方案'], ['1', '备选方案']], '0');
    const merchant = h('input', { maxlength: 42, required: true });
    const operator = h('input', { maxlength: 28, required: true });
    const save = h('button', { type: 'submit' }, '预留贴息');
    const sheet = h('section', { class: 'card' });
    const showLedger = () => sheet.replaceChildren(h('h2', {}, '选定方案逐月明细'), previewRows(choices[index.value]));
    index.addEventListener('change', showLedger);
    showLedger();
    const reserve = h('form', { onsubmit: async event => {
      event.preventDefault();
      const selected = choices[index.value];
      save.disabled = true;
      try {
        const saved = await submit('reserve', { application: selected.flow.app,
          stamp: selected.stamp, merchant: merchant.value, operator: operator.value });
        if (live()) go({ view: 'history', id: saved.result.id });
      } catch (error) {
        report(error.message, true);
        save.disabled = false;
      }
    } }, label('要预留的方案', index), label('门店名称', merchant), label('办理人', operator), save);
    info.replaceChildren(h('div', { class: 'pair', 'data-compared': '' },
      offer('主方案', result.primary), offer('备选方案', result.alternative)),
    h('p', { class: 'muted' }, '备选方案相对成本差 ' + money(result.difference.cost) +
      ' · 最高单月净还款差 ' + money(result.difference.peak)), reserve, sheet,
      cashPanel(result, preview, live, report));
    performance.mark('quote:compared');
  }
  return [head('融资测算', '以分记账，综合年化根据实际净收款和逐月还款计算。'),
    h('div', { class: 'columns' }, form, info)];
}
