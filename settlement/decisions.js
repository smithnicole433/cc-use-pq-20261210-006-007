import { int, label, must } from '../terms/checks.js';
import { quote } from './subsidy.js';
import { digest } from './digest.js';

export function placeHold(state, raw, at) {
  const computed = quote(state, raw.application);
  must(computed.stamp === raw.stamp, 'stale', '额度或测算条件已变化，请重新测算', 409);
  const held = {
    id: state.quotes.length + 1, status: 'reserved', at, revision: state.revision + 1,
    merchant: label(raw.merchant, 42, '门店'), operator: label(raw.operator, 28, '办理人'),
    ...computed, certificate: digest({ stamp: computed.stamp, at, number: state.quotes.length + 1 }),
    outcome: null,
  };
  state.quotes.push(held);
  return held;
}

export function atNumber(state, id) {
  int(id, 1, 999999, '测算编号');
  const row = state.quotes[id - 1];
  must(row && row.id === id, 'quote', '不存在这个已预留的测算', 404);
  return row;
}

export function resolveHold(state, raw, at) {
  const row = atNumber(state, raw.id);
  must(['confirmed', 'cancelled'].includes(raw.status), 'outcome', '请选择确认或释放');
  must(row.status === 'reserved', 'status', '这份预留已办理', 409);
  must(raw.certificate === row.certificate, 'stale', '凭据校验未通过，请重新读取', 409);
  row.outcome = { at, revision: state.revision + 1, status: raw.status, operator: label(raw.operator, 28, '办理人'),
    note: label(raw.note, 140, '说明') };
  row.status = raw.status;
  return row;
}

export function verifyDecision(row) {
  const expected = digest({ flow: row.flow, total: row.total, annual: row.annual, pools: row.pools });
  must(expected === row.stamp && row.certificate === digest({ stamp: row.stamp, at: row.at, number: row.id }),
    'storage', '测算冻结凭据不一致', 500);
  must(['reserved', 'confirmed', 'cancelled'].includes(row.status) &&
    (row.status === 'reserved' ? row.outcome === null : row.outcome?.status === row.status),
  'storage', '测算状态不一致', 500);
  return row;
}

export function list(state, county, status) {
  return state.quotes.filter(row => (!county || row.flow.app.county === county) && (!status || row.status === status))
    .map(({ id, at, merchant, flow, status, total }) =>
      ({ id, at, merchant, county: flow.app.county, product: flow.app.product, status, cost: total.cost, offset: total.offset }))
    .toReversed();
}
