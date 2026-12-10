import { cells, h, head, label, link, money, pick, statusNames, table } from './widgets.js';

export async function render({ query, read, go }) {
  const county = query.get('county') ?? '';
  const status = query.get('status') ?? '';
  const [data, directory] = await Promise.all([read('list', { county, status }), read('directory')]);
  const location = pick('county', [['', '全部县域'], ...directory.counties.map(row => [row.id, row.title])], county);
  const lifecycle = pick('status', [['', '全部状态'], ...Object.entries(statusNames)], status);
  const form = h('form', { onsubmit: event => {
    event.preventDefault();
    go({ view: 'records', county: location.value, status: lifecycle.value });
  } }, h('div', { class: 'pair' }, label('筛选县域', location), label('筛选状态', lifecycle)),
  h('button', { type: 'submit' }, '查看预留'));
  return [head('预留台账', '账册修订 ' + data.revision), form,
    data.rows.length ? h('section', { class: 'card', 'data-records': data.rows.length },
      table(['编号', '门店', '状态', '贴息', '净成本', '明细'], data.rows.map(row => cells(
        { 'data-case': row.id, 'data-status': row.status }, [row.id, row.merchant, statusNames[row.status],
          money(row.offset), money(row.cost), link('打开 #' + row.id, { view: 'history', id: row.id })])))) :
      h('p', {}, '没有符合条件的预留。')];
}
