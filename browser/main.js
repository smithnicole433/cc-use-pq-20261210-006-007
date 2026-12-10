import { call, submissions } from './api.js';
import { h, head, link, money } from './widgets.js';

const loaders = {
  estimate: () => import('./estimate.js'),
  records: () => import('./register.js'),
  history: () => import('./history.js'),
  treasury: () => import('./treasury.js'),
  chart: () => import('./chart.js'),
  adjustments: () => import('./adjustments.js'),
  adjust: () => import('./adjust.js'),
};
const main = document.querySelector('main');
const status = document.querySelector('#status');
const submit = submissions();
let current;

function go(target) {
  history.pushState(null, '', '/?' + new URLSearchParams(target));
  void render();
}

async function home(read) {
  const data = await read('pools');
  const tiles = data.counties.map(item => h('section', { class: 'card', 'data-county': item.id },
    h('h2', {}, item.title),
    Object.entries(item.pools).map(([year, value]) =>
      h('p', { 'data-pool': year }, year + ' 可用 ' + money(value.available) + ' · 已确认 ' + money(value.confirmed))),
    h('nav', {}, link('年度额度明细', { view: 'treasury', county: item.id, year: '2027' }),
    link('测算' + item.title, { view: 'estimate', county: item.id }))));
  return [head('县域资金概况', '合成业务演练。所有金额和条件均为示例。'),
    h('p', { 'data-aggregate': data.available }, '全部年度可用 ' + money(data.available) +
      ' · 已预留 ' + money(data.reserved)),
    h('div', { class: 'tiles' }, tiles)];
}

async function render() {
  current?.abort();
  const controller = current = new AbortController();
  const live = () => current === controller;
  const query = new URL(location.href).searchParams;
  const requested = query.get('view');
  const view = Object.hasOwn(loaders, requested) ? requested : 'home';
  const read = (path, args) => call(path, args, { signal: controller.signal });
  const preview = (path, body) => call(path, {}, { signal: controller.signal, body });
  const report = (message, warning = false) => {
    if (!live()) return;
    status.textContent = message;
    status.classList.toggle('warning', warning);
  };
  const refresh = () => { if (live()) void render(); };
  main.setAttribute('aria-busy', 'true');
  main.removeAttribute('data-work');
  main.replaceChildren();
  report('');
  for (const el of document.querySelectorAll('[data-link]')) {
    if (el.dataset.link === view) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  }
  try {
    const content = view === 'home' ? await home(read) :
      await (await loaders[view]()).render({ query, read, preview, submit, report, refresh, live, go });
    if (!live()) return;
    main.append(...content);
    main.dataset.work = view;
    performance.mark(view + ':ready');
  } catch (error) {
    if (live()) main.append(head('无法打开工作区', error.message), link('返回资金概况', {}));
  } finally {
    if (live()) main.setAttribute('aria-busy', 'false');
  }
}

document.addEventListener('click', event => {
  const link = event.target.closest('a[href]');
  if (!link || link.origin !== location.origin || link.hasAttribute('download') || link.target ||
      event.button !== 0 || event.defaultPrevented || event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
  event.preventDefault();
  history.pushState(null, '', link.href);
  void render();
});
addEventListener('popstate', () => void render());
void render();
