import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const hash = value => createHash('sha256').update(value).digest('hex');
const open = (page, name) => page.getByRole('link', { name, exact: true }).click();
const press = (page, name) => page.getByRole('button', { name, exact: true }).click();

async function reserve(page, name, number, alternate) {
  await press(page, '对比两种安排');
  await page.locator('[data-compared]').waitFor();
  const estimate = await page.locator('[data-option="主方案"] [data-offset]').getAttribute('data-offset');
  if (number === 1) {
    await page.getByLabel('首期前可用现金（元）').fill('0');
    await press(page, '试算淡旺季');
    const cash = page.locator('[data-cash="主方案"]');
    await cash.waitFor();
    assert.match(await cash.locator('[data-cash-month="2028-01"]').textContent(), /淡季/);
    assert.ok((await cash.locator('p').first().textContent()).includes('2028-01'));
  }
  if (alternate) await page.getByLabel('要预留的方案').selectOption('1');
  await page.getByLabel('门店名称').fill(name);
  await page.getByLabel('办理人', { exact: true }).fill('许工');
  await press(page, '预留贴息');
  await page.locator('[data-work="history"]').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('id'), String(number));
  return Number(estimate);
}

async function conclude(page, status, text) {
  await page.getByLabel('办理结果').selectOption(status);
  await page.getByLabel('复核人').fill('卫工');
  await page.getByLabel('办理说明').fill(text);
  await press(page, '办理预留');
  await page.locator('[data-state="' + status + '"]').waitFor();
}

async function download(page, title, filename) {
  const initiated = page.waitForEvent('download');
  await open(page, title);
  const result = await initiated;
  assert.equal(result.suggestedFilename(), filename);
  const stream = await result.createReadStream();
  const data = [];
  for await (const piece of stream) data.push(piece);
  return Buffer.concat(data).toString('utf8');
}

export async function office(page, origin, phase) {
  await page.goto(origin);
  await phase('home');

  await open(page, '测算溪桥县');
  await phase('estimate');
  await page.getByLabel('借款金额（元）').fill('120000');
  const offer = await reserve(page, '槐树杂货铺', 1, false);
  await phase('history', 'reserve-primary');
  const seal = await page.locator('[data-certificate]').getAttribute('data-certificate');
  const firstCSV = await download(page, '下载逐月 CSV', 'quote-1.csv');
  assert.match(firstCSV, /槐树杂货铺.*2027-11/);
  assert.match(firstCSV, /槐树杂货铺.*2028-01/);
  assert.equal(offer, 131040);

  await open(page, '融资测算');
  await page.getByLabel('借款金额（元）').fill('120000');
  await reserve(page, '茶街小门店', 2, true);
  await conclude(page, 'cancelled', '放弃这笔预留');
  await phase('history', 'release-alternative');
  await open(page, '预留台账');
  await phase('records');
  assert.equal(await page.locator('[data-case="2"]').getAttribute('data-status'), 'cancelled');
  await open(page, '打开 #1');
  await page.locator('[data-state="reserved"]').waitFor();
  await conclude(page, 'confirmed', '冻结确认');
  assert.equal(await page.locator('[data-certificate]').getAttribute('data-certificate'), seal);
  assert.equal(await download(page, '下载逐月 CSV', 'quote-1.csv'), firstCSV);
  await phase('history', 'confirmed');

  await open(page, '查看还款曲线');
  await phase('chart');
  await page.getByLabel('定位还款月').selectOption('2028-01');
  await page.locator('[data-point="2028-01"]').waitFor();
  const visual = hash(await page.locator('canvas').evaluate(element => element.toDataURL()));
  await open(page, '核对这期凭据');
  await phase('history', 'point-evidence');
  const month = await page.locator('[data-focus="true"]').getAttribute('data-month');
  assert.equal(month, '2028-01');

  await open(page, '县域门店融资测算台');
  await page.locator('[data-work="home"]').waitFor();
  await page.locator('[data-county="brook"]').getByRole('link', { name: '年度额度明细' }).click();
  await phase('treasury');
  const movement = await page.locator('[data-movement]').evaluateAll(rows => rows.map(row => row.dataset.movement));
  assert.deepEqual(movement, ['reserved', 'reserved', 'cancelled', 'confirmed']);
  const data = await download(page, '下载额度变动 CSV', 'brook-2027.csv');
  assert.match(data, /溪桥县,2027,2,茶街小门店,.*cancelled/);
  return { seal, offer, visual, month, movement, firstCSV: hash(firstCSV), movementsCSV: hash(data) };
}

export async function narrow(page, origin, phase) {
  await page.goto(origin + '?view=estimate&county=field');
  await phase('estimate');
  await page.getByLabel('用途').selectOption('seasonal');
  await press(page, '对比两种安排');
  await page.locator('[data-option="主方案"] [data-offset="0"]').waitFor();
  assert.match(await page.locator('[data-month="2027-11"]').textContent(), /用途或期数不适用/);
  await page.getByLabel('贴息口径').selectOption('stock');
  await press(page, '对比两种安排');
  await page.locator('[data-compared]').waitFor();
  const offset = Number(await page.locator('[data-option="主方案"] [data-offset]').getAttribute('data-offset'));
  assert.ok(offset > 0);
  const ready = (await page.locator('[data-month="2027-11"]').textContent()).includes('按规则计入');
  assert.ok(ready);
  await phase('estimate', 'eligible');
  return { offset, ready };
}
