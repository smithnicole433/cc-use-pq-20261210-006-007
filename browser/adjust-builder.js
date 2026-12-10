import { h, label, pick, ratio } from './widgets.js';

const useTitle = { upgrade: '门店设备更新', opening: '新开门店', seasonal: '节令备货' };

export function paintBuilder(root, d, ctx, repaint) {
  const { submit, report } = ctx;
  const { county, year } = ctx;
  const dir = d.directory ?? { counties: [], policies: [], uses: {} };
  const region = dir.counties.find(c => c.id === county) ?? { title: county };
  const policySel = pick('policy', dir.policies.map(p => [p.id,
    p.title + '（现比例 ' + ratio(p.monthlyRate) + '）']), 'reopen');
  const useSel = h('select', { name: 'use' });
  const rateInput = h('input', { type: 'number', step: '0.01', min: '0', max: '100', required: true, value: '42.00' });
  const effective = h('input', { type: 'month', value: year + '-02', min: year + '-01', max: year + '-12', required: true });
  const operator = h('input', { maxlength: 28, required: true, autocomplete: 'off' });
  function syncUses() {
    const rule = dir.policies.find(p => p.id === policySel.value);
    useSel.replaceChildren(...(rule?.uses ?? []).map(use =>
      h('option', { value: use, selected: use === 'upgrade' }, dir.uses[use] ?? useTitle[use] ?? use)));
    if (rule) rateInput.value = (rule.monthlyRate / 100).toFixed(2);
  }
  policySel.addEventListener('change', syncUses);
  syncUses();
  const button = h('button', { type: 'submit' }, '生成待发布调整');
  const form = h('form', { class: 'adjust-builder-form', onsubmit: async event => {
    event.preventDefault();
    const rate = Math.round(Number(rateInput.value) * 100);
    button.disabled = true;
    try {
      const saved = await submit('save-adjust', { county, year, policy: policySel.value,
        use: useSel.value, effective: effective.value, rate, operator: operator.value });
      repaint({ ...d, adjustment: saved.result.adjustment, impact: saved.result.impact,
        pool: saved.result.impact.pool });
      report('已生成待发布调整 #' + saved.result.adjustment.id + '，请核对影响后发布。');
    } catch (error) {
      report(error.message, true);
      button.disabled = false;
    }
  } },
    h('h2', {}, region.title + ' · ' + year + ' 财年贴息比例调整'),
    h('p', { class: 'muted' }, '范围按县域、贴息口径、用途和实际生效月份确定；保存后为待发布状态，不影响任何新申请。'),
    h('div', { class: 'pair' }, label('贴息口径', policySel), label('资金用途', useSel)),
    h('div', { class: 'pair' }, label('实际生效月份', effective), label('新贴息比例（%）', rateInput)),
    label('经办人', operator), button);
  root.replaceChildren(h('section', { class: 'card', 'data-adjust-builder': '' }, form));
}
