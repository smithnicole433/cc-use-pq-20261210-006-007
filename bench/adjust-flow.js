import assert from 'node:assert/strict';
import { quote } from '../settlement/subsidy.js';

// 与验收脚本共用的合成场景：溪桥县 2028 财年 reopen/upgrade 老凭据，
// 比例 42.00% → 36.00%，自 2028-02 生效；预览前已实际抵扣 3 期，
// 2028-02 的旧条件扣抵在工作区打开后、发布前才补记（竞态规则）。
export const ADJUST_SCENARIO = {
  county: 'brook', year: '2028', policy: 'reopen', use: 'upgrade', effective: '2028-02',
  oldRate: 4200, newRate: 3600,
  firstMonth: '2028-02', firstOld: 15120, firstNew: 12960,
  previewRelease: 10800, finalRelease: 8640,
  poolAtOpen: 247600, projectedAtOpen: 258400, poolAfterPublish: 256240,
  newQuoteTotal: 120240, febNew: 12960, marNew: 11520,
  merchant: '槐树杂货铺',
};

const application = { county: 'brook', product: 'evenly', policy: 'reopen', use: 'upgrade',
  first: '2027-11', term: 12, amount: 12000000 };

export function seedAdjustment(store) {
  const preview = quote(store.snapshot(), application);
  const held = store.perform('reserve', 'adjust-bench-reserve-01', {
    application, stamp: preview.stamp, merchant: ADJUST_SCENARIO.merchant, operator: '许工' });
  const certificate = held.result.certificate;
  store.perform('conclude', 'adjust-bench-confirm-01', { id: 1, certificate,
    status: 'confirmed', operator: '卫工', note: '整笔冻结凭据确认' });
  for (const [key, month] of [['adjust-bench-ded-11', '2027-11'],
    ['adjust-bench-ded-12', '2027-12'], ['adjust-bench-ded-01', '2028-01']]) {
    store.perform('deduct-period', key, { id: 1, month, operator: '卫工' });
  }
  const draft = store.perform('save-adjust', 'adjust-bench-draft-01', {
    county: ADJUST_SCENARIO.county, year: ADJUST_SCENARIO.year, policy: ADJUST_SCENARIO.policy,
    use: ADJUST_SCENARIO.use, effective: ADJUST_SCENARIO.effective,
    rate: ADJUST_SCENARIO.newRate, operator: '经办员' });
  return { certificate, draftId: draft.result.adjustment.id };
}

function pathOf(url) {
  const u = new URL(url);
  return u.pathname + u.search;
}

async function overview(page) {
  return page.locator('[data-adjust-overview]').evaluate(el => ({
    status: el.dataset.adjustStatus, firstMonth: el.dataset.firstMonth,
    release: Number(el.dataset.release), pool: Number(el.dataset.poolAvailable),
    projected: Number(el.dataset.projectedAvailable) }));
}

export async function adjustInspection(page, origin, phase) {
  const log = [];
  let seq = 0;
  page.on('request', request => log.push({ n: ++seq, at: Date.now(),
    method: request.method(), type: request.resourceType(), path: pathOf(request.url()) }));

  // 1) 冷缓存直接打开待发布调整工作区（首阶段资源窗口即 17 KiB 计量段）
  await page.goto(origin + '/?view=adjust&county=brook&year=2028&id=1', { waitUntil: 'domcontentloaded' });
  await phase('adjust', 'adjust-open');
  await page.locator('[data-adjust-status="draft"]').waitFor();
  const open = await overview(page);
  assert.deepEqual(open, { status: 'draft', firstMonth: '2028-02',
    release: ADJUST_SCENARIO.previewRelease, pool: ADJUST_SCENARIO.poolAtOpen,
    projected: ADJUST_SCENARIO.projectedAtOpen });
  assert.equal(await page.locator('[data-first-old]').getAttribute('data-first-old'),
    String(ADJUST_SCENARIO.firstOld));
  assert.equal(await page.locator('[data-first-new]').getAttribute('data-first-new'),
    String(ADJUST_SCENARIO.firstNew));
  assert.match(await page.locator('[data-first-month-value]').textContent(), /2028-02/);
  assert.match(await page.locator('[data-source]').textContent(), /溪桥县\s*·\s*2028/);
  assert.match(await page.locator('[data-pool-value]').textContent(), /¥2,476\.00/);
  assert.equal(await page.locator('[data-adjust-month]').count(), 9);
  assert.equal(await page.locator('[data-adjust-month="2028-02"]').getAttribute('data-locked'), null);

  // 2) 记录打开逐期依据前后引起的请求
  const evidenceBoundary = log.length;
  await page.locator('[data-evidence-link="1"]').click();
  await phase('history', 'evidence');
  await page.locator('[data-deduction-count="3"]').waitFor();
  await page.locator('[data-month="2028-01"][data-focus]').count();
  const evidenceRequests = log.slice(Math.max(0, evidenceBoundary - 2)).map(row => ({ ...row }));
  assert.ok(evidenceRequests.some(row => row.path.startsWith('/assets/history-')));
  assert.ok(evidenceRequests.some(row => row.path.includes('/api/statement?id=1&year=2028')));

  // 3) 政策预览之后、发布之前，上一个按旧条件的扣抵才记入（2028-02）
  const late = await page.request.post(origin + '/api/deduct-period', { data: {
    request: 'adjust-bench-late-feb',
    data: { id: 1, month: '2028-02', operator: '卫工', note: '预览后补记旧条件扣抵' } } });
  assert.equal(late.status(), 201);

  // 4) 返回工作区，核对发布范围与新余额已按当前账册重算
  await page.goBack();
  await phase('adjust', 'adjust-back');
  await page.locator('[data-adjust-status="draft"]').waitFor();
  const back = await overview(page);
  assert.equal(back.release, ADJUST_SCENARIO.finalRelease);
  assert.equal(back.projected, ADJUST_SCENARIO.poolAfterPublish);
  const febRow = page.locator('[data-adjust-month="2028-02"]');
  assert.equal(await febRow.getAttribute('data-locked'), 'true');
  assert.equal(await febRow.getAttribute('data-changed'), null);

  // 5) 同一次查验中经办人确认发布（CLS 由 profile 全程计量，上限 0.05）
  await page.getByLabel('经办人', { exact: true }).fill('林经办');
  await page.getByLabel('办理说明（可选）').fill('财年后续月份贴息比例下调发布');
  await page.locator('[data-publish]').click();
  await page.locator('[data-adjust-status="published"]').waitFor();
  await page.locator('[data-published-receipt]').waitFor();
  await phase('adjust', 'published');
  const published = await overview(page);
  assert.equal(published.status, 'published');
  assert.equal(published.pool, ADJUST_SCENARIO.poolAfterPublish);
  assert.equal(published.projected, ADJUST_SCENARIO.poolAfterPublish);

  const movements = await (await page.request.get(
    origin + '/api/movements?county=brook&year=2028&limit=50')).json();
  const adjustedEvents = movements.rows.filter(row => row.status === 'adjusted');
  assert.equal(adjustedEvents.length, 1);
  assert.equal(adjustedEvents[0].amount, ADJUST_SCENARIO.finalRelease);
  assert.equal(movements.pools.available, ADJUST_SCENARIO.poolAfterPublish);
  assert.equal(movements.rows.at(-1).available, movements.pools.available);

  // 6) 发布后第一笔新申请：走测算台 UI 对比并预留
  await page.getByRole('link', { name: '融资测算', exact: true }).click();
  await phase('estimate', 'estimate-new');
  await page.getByLabel('借款金额（元）').fill('120000');
  await page.getByRole('button', { name: '对比两种安排', exact: true }).click();
  await page.locator('[data-compared]').waitFor();
  const newOffset = Number(await page.locator('[data-option="主方案"] [data-offset]').getAttribute('data-offset'));
  assert.equal(newOffset, ADJUST_SCENARIO.newQuoteTotal);
  assert.match(await page.locator('[data-month="2028-02"]').textContent(), /¥129\.60/);
  assert.match(await page.locator('[data-month="2028-03"]').textContent(), /¥115\.20/);
  assert.match(await page.locator('[data-month="2028-01"]').textContent(), /¥168\.00/);
  await page.getByLabel('门店名称').fill('塘口新门店');
  await page.getByLabel('办理人', { exact: true }).fill('何工');
  await page.getByRole('button', { name: '预留贴息', exact: true }).click();
  await phase('history', 'new-reserve');
  assert.equal(new URL(page.url()).searchParams.get('id'), '2');
  await page.locator('[data-certificate]').waitFor();
  assert.match(await page.locator('[data-frozen-table] [data-month="2028-02"]').textContent(), /¥129\.60/);

  // 7) 店主从原凭据 #1 核对调整后的待缴期次与原签发承诺
  await page.getByRole('link', { name: '预留台账', exact: true }).click();
  await phase('records', 'records');
  await page.locator('[data-case="1"] a').click();
  await phase('history', 'owner-cert');
  const seal = await page.locator('[data-certificate]').getAttribute('data-certificate');
  await page.locator('[data-adjusted-schedule]').waitFor();
  const febAdjusted = await page.locator('[data-adjust-row="2028-02"]').textContent();
  assert.match(febAdjusted, /¥151\.20[\s\S]*¥151\.20[\s\S]*¥10,208\.80/);
  assert.match(febAdjusted, /已实际抵扣/);
  const marAdjusted = await page.locator('[data-adjust-row="2028-03"]').textContent();
  assert.match(marAdjusted, /¥134\.40[\s\S]*¥115\.20[\s\S]*¥10,204\.80/);
  assert.match(marAdjusted, /按新比例待缴/);
  const frozenMar = await page.locator('[data-frozen-table] [data-month="2028-03"]').textContent();
  assert.match(frozenMar, /¥320\.00/);
  assert.match(frozenMar, /¥134\.40/);
  const csv = await (await page.request.get(origin + '/api/csv?id=1')).text();
  assert.match(csv, /2028-02,9000000,1000000,36000,0,15120,1020880,8000000/);
  assert.match(csv, /2028-03,8000000,1000000,32000,0,13440,1018560,7000000/);

  // 8) 生产入口：县年度账册 → 调整工作区
  await page.getByRole('link', { name: '年度账册', exact: true }).click();
  await phase('treasury', 'treasury-entry');
  const entryHref = await page.locator('[data-adjust-entry]').getAttribute('href');
  assert.match(entryHref, /[?&]view=adjust/);
  await page.locator('[data-adjust-entry]').click();
  await phase('adjust', 'adjust-from-ledger');
  await page.locator('[data-adjust-status="published"]').waitFor();

  return {
    seal, open, back, published, newOffset,
    evidenceRequests,
    requestCount: log.length,
    requests: log,
    febAdjusted: febAdjusted.replace(/\s+/g, ' ').trim(),
    marAdjusted: marAdjusted.replace(/\s+/g, ' ').trim(),
  };
}
