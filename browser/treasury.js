import { cells, h, head, label, link, money, pick, statusNames, table } from './widgets.js';

export async function render({ query, read, go }) {
  const directory = await read('directory');
  const selected = directory.counties.find(row => row.id === query.get('county')) ?? directory.counties[0];
  const values = Object.keys(selected.annual);
  const year = query.get('year') ?? values[0];
  const start = query.get('start') ?? '0';
  const data = await read('movements', { county: selected.id, year, start });
  const locations = pick('county', directory.counties.map(row => [row.id, row.title]), selected.id);
  const fiscal = pick('year', values.map(value => [value, value + ' 年']), year);
  const form = h('form', { onsubmit: event => {
    event.preventDefault();
    go({ view: 'treasury', county: locations.value, year: fiscal.value });
  } }, h('div', { class: 'pair' }, label('账册县域', locations), label('财年', fiscal)),
  h('button', { type: 'submit' }, '查额度明细'));
  const params = { view: 'treasury', county: selected.id, year };
  const pager = h('nav', { 'aria-label': '明细分页' },
    data.start > 0 ? link('上一页', { ...params, start: Math.max(data.start - data.limit, 0) }) : null,
    data.start + data.limit < data.total ? link('下一页', { ...params, start: data.start + data.limit }) : null,
    h('span', {}, data.total + ' 次变动'));
  const adjustEntry = h('a', { class: 'adjust-entry', 'data-adjust-entry': '',
    href: '/?' + new URLSearchParams({ view: 'adjust', county: selected.id, year }) },
    '办理 ' + year + ' 财年后续月份贴息比例调整 →');
  const summary = h('section', { class: 'card', 'data-available': data.pools.available },
    h('h2', {}, selected.title + ' · ' + year),
    h('p', {}, '总额 ' + money(data.pools.ceiling) + ' · 可用 ' + money(data.pools.available)),
    h('p', {}, '已预留 ' + money(data.pools.reserved) + ' · 已确认 ' + money(data.pools.confirmed)),
    h('div', { class: 'line' }, adjustEntry,
      h('a', { download: true, href: '/api/movement-csv?' + new URLSearchParams({ county: selected.id, year }) },
        '下载额度变动 CSV')));
  return [head('年度额度账册'), h('div', { class: 'columns' }, form, summary),
    data.rows.length ? table(['次序', '凭据', '门店', '动作', '变动后可用', '时间 UTC'], data.rows.map(row =>
      cells({ 'data-movement': row.status }, [row.sequence, link('#' + row.id, { view: 'history', id: row.id }),
        row.merchant, statusNames[row.status] ?? row.status, money(row.available), row.at]))) :
      h('p', {}, '该年度没有额度变动。'), pager];
}
