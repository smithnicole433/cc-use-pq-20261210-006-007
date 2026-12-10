import assert from 'node:assert/strict';

const app = {
  county: 'brook', product: 'evenly', policy: 'reopen',
  use: 'upgrade', first: '2027-11', term: 12, amount: 12000000,
};
const cut = {
  county: 'brook', policy: 'reopen', effective: '2028-01',
  monthlyRate: 3000, monthlyCap: 21000, annualCap: 126000,
};

async function call(page, origin, path, body) {
  const response = await page.request[body ? 'post' : 'get'](
    origin + '/api/' + path,
    body ? { data: body } : undefined,
  );
  assert.ok([200, 201].includes(response.status()), path + ' 预置失败');
  return response.json();
}

// 窄屏冷缓存工况：预置数据走请求上下文，不污染页面缓存；
// 浏览器第一次加载就是待发布调整工作区，随后全程 SPA 内导航以便分段计量。
export async function adjustmentDesk(page, origin, phase) {
  // 经办台外预置：一笔整笔冻结凭据和一份待发布调整。
  const offer = await call(page, origin, 'preview', app);
  await call(page, origin, 'reserve', {
    request: 'adjust-seed-reserve',
    data: { application: offer.flow.app, stamp: offer.stamp, merchant: '槐树杂货铺', operator: '许工' },
  });
  const draft = await call(page, origin, 'adjustment-draft', {
    request: 'adjust-seed-draft', data: { data: cut, operator: '卫工' },
  });
  const id = draft.result.id;

  // 冷缓存直接打开待发布调整：概况、能用额度和发布状态在同一屏可读。
  await page.goto(origin + '/?view=adjust&id=' + id);
  await phase('adjust', 'cold-adjust');
  await page.locator('[data-summary]').waitFor();
  assert.equal(await page.locator('[data-first]').getAttribute('data-first'), '2028-01');
  const readable = await page.locator('main').innerText();
  assert.match(readable, /待发布/);
  assert.match(readable, /原签发贴息/);
  assert.match(readable, /调整后贴息/);
  assert.match(readable, /2028 年/);

  // 打开逐期依据：这一步单独记录引起的请求。
  await page.getByRole('button', { name: /打开逐期依据/ }).click();
  await page.locator('[data-basis]:not([hidden])').waitFor();
  await phase('adjust', 'basis-open');
  assert.ok(await page.locator('[data-period="2028-01"]').count());

  // 同一次查验中继续办理发布。
  await page.getByLabel('发布经办人').fill('卫工');
  await page.getByRole('button', { name: '确认发布' }).click();
  await page.locator('[data-published]').waitFor();
  await phase('adjust', 'published');

  // 发布后第一笔新申请：生效月按新金额，生效月前仍按原签发口径。
  const fresh = await call(page, origin, 'preview', app);
  const jan = fresh.flow.months.find(row => row.month === '2028-01');
  const nov = fresh.flow.months.find(row => row.month === '2027-11');
  assert.equal(jan.basis, 'adjusted');
  assert.equal(nov.basis, 'issued');

  // 一张老凭据：通过工作区内链接（SPA）打开，调整后待缴与原签发承诺并列可查。
  await page.getByRole('link', { name: '打开原凭据' }).click();
  await phase('history', 'adjusted-certificate');
  assert.equal(await page.locator('[data-adjusted-periods]').getAttribute('data-adjusted-periods'), '10');
  const row = page.locator('[data-adjusted-month="2028-01"]');
  await row.waitFor();
  assert.match(await row.innerText(), /10,280\.00/);
  assert.equal(await page.locator('[data-basis="issued"]').count(), 2);

  return {
    id,
    firstMonth: '2028-01',
    newJanuaryOffset: jan.offset,
    oldJanuaryOffset: 16800,
    adjustedPeriods: 10,
    issuedPeriods: 2,
  };
}
