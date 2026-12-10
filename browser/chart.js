import { h, head, label, link, money, pick } from './widgets.js';

export function coordinates(series, width, height) {
  const top = Math.max(1, ...series.map(row => row.gross));
  const base = height - 26;
  const unit = (height - 48) / top;
  return series.map((row, index) => ({
    ...row, x: 47 + index / Math.max(1, series.length - 1) * (width - 71),
    grossY: base - row.gross * unit, netY: base - row.net * unit, base,
  }));
}

function paint(canvas, series, focus) {
  const ctx = canvas.getContext('2d', { alpha: false });
  const { width, height } = canvas;
  const positions = coordinates(series, width, height);
  ctx.fillStyle = '#f0f7f5';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#4e7470';
  ctx.beginPath();
  ctx.moveTo(45, 15);
  ctx.lineTo(45, height - 26);
  ctx.lineTo(width - 12, height - 26);
  ctx.stroke();
  for (const [key, color] of [['grossY', '#9e5c2b'], ['netY', '#177575']]) {
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    for (const [index, row] of positions.entries()) {
      const prior = positions[index - 1];
      ctx.beginPath();
      if (prior) {
        ctx.moveTo(prior.x, prior[key]);
        ctx.lineTo(row.x, row[key]);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(row.x, row[key], row.month === focus ? 5 : 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.fillStyle = '#264341';
  ctx.font = '12px system-ui';
  if (positions.length) {
    ctx.fillText(positions[0].month, 45, height - 9);
    ctx.fillText(positions.at(-1).month, width - 83, height - 9);
  }
}

export async function render({ query, read }) {
  const row = await read('chart', { id: query.get('id') });
  const chooser = pick('month', row.periods.map(item => [item.month, item.month]), row.peak);
  const canvas = h('canvas', { width: 660, height: 240, 'aria-label': '逐月总还款及净还款' });
  const info = h('div', { class: 'stack', 'aria-live': 'polite' });
  function show() {
    const point = row.periods.find(item => item.month === chooser.value);
    paint(canvas, row.periods, point.month);
    info.dataset.point = point.month;
    info.replaceChildren(h('p', {}, '总还款 ' + money(point.gross) + ' · 贴息 ' + money(point.offset) +
      ' · 净还款 ' + money(point.net)),
    link('核对这期凭据', { view: 'history', id: row.id, year: point.month.slice(0, 4), at: point.month }));
    performance.mark('month:painted');
  }
  chooser.addEventListener('change', show);
  show();
  return [head('逐月还款曲线', '棕线为总还款，青线为贴息后净还款。'),
    h('section', { class: 'card' }, elHeader(row.id), label('定位还款月', chooser), canvas, info)];
}

function elHeader(id) {
  return h('h2', {}, '测算 #' + id);
}
