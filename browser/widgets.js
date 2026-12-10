export const statusNames = { reserved: '已预留', confirmed: '已确认', cancelled: '已释放', adjusted: '调整释放' };
export const reasons = { applied: '按规则计入', pool: '年度池不足', 'annual-cap': '达到单笔年度上限',
  expired: '已超政策期', purpose: '用途或期数不适用' };

const yen = new Intl.NumberFormat('zh-CN', { currency: 'CNY', style: 'currency' });

export const money = cents => yen.format(cents / 100);
export const rate = value => (value / 100).toFixed(2) + '%';
export const ratio = value => (value / 100).toFixed(2) + '%';

export function h(tag, attrs = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else if (value != null && value !== false) element.setAttribute(name, value === true ? '' : value);
  }
  element.append(...children.flat(Infinity).filter(value => value != null && value !== false));
  return element;
}

export function label(name, control) {
  control.setAttribute('aria-label', name);
  return h('label', {}, h('span', {}, name), control);
}

export function pick(name, options, active) {
  return h('select', { name }, options.map(([id, text]) =>
    h('option', { value: id, selected: id === active }, text)));
}

export function link(text, query) {
  return h('a', { href: '/?' + new URLSearchParams(query) }, text);
}

export function head(title, caption) {
  return h('div', {}, h('h1', {}, title), caption ? h('p', { class: 'muted' }, caption) : null);
}

export function table(titles, rows) {
  return h('div', { class: 'table' }, h('table', {},
    h('thead', {}, h('tr', {}, titles.map(value => h('th', { scope: 'col' }, value)))),
    h('tbody', {}, rows)));
}

export function cells(attrs, values) {
  return h('tr', attrs, values.map(value => h('td', {}, value)));
}
