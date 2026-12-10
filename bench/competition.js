import assert from 'node:assert/strict';

const inspectPreview = {
  county: 'brook', product: 'evenly', policy: 'reopen', use: 'upgrade',
  first: '2027-11', term: 12, amount: 12000000,
};

async function request(page, origin, path, input) {
  const response = await page.request.post(origin + '/api/' + path, { data: input });
  return { status: response.status(), data: await response.json() };
}

async function contender(page, origin) {
  const first = await request(page, origin, 'preview', inspectPreview);
  assert.equal(first.status, 200);
  const hold = await request(page, origin, 'reserve', { request: 'field-conflict-other', data: {
    application: inspectPreview, stamp: first.data.stamp, merchant: '邻县茶货铺', operator: '林工',
  } });
  assert.equal(hold.status, 201);
  return hold.data.result;
}

async function state(page, origin) {
  const [reserves, accounts] = await Promise.all([
    page.request.get(origin + '/api/list'),
    page.request.get(origin + '/api/pools'),
  ]);
  assert.equal(reserves.status(), 200);
  assert.equal(accounts.status(), 200);
  return { reserves: (await reserves.json()).rows, pools: await accounts.json() };
}

export async function race(page, origin, phase) {
  await page.goto(origin + '?view=estimate');
  await phase('estimate', 'open-estimate');
  const button = name => page.getByRole('button', { name, exact: true });
  const fill = async () => {
    await page.getByLabel('门店名称').fill('山塘门店');
    await page.getByLabel('办理人', { exact: true }).fill('何工');
  };
  await page.getByLabel('借款金额（元）').fill('120000');
  await button('对比两种安排').click();
  await page.locator('[data-compared]').waitFor();
  await fill();
  const foreign = await contender(page, origin);
  assert.equal(foreign.total.offset, 131040);
  await button('预留贴息').click();
  await page.getByRole('status').getByText(/额度或测算条件已变化/).waitFor();
  await phase('estimate', 'denied-preview');
  const after = await state(page, origin);
  assert.equal(after.reserves.length, 1);
  assert.equal(after.pools.reserved, foreign.total.offset);
  assert.equal(after.pools.confirmed, 0);

  await button('对比两种安排').click();
  await page.locator('[data-compared]').waitFor();
  await fill();
  await button('预留贴息').click();
  await phase('history', 'new-reserve');
  const final = await state(page, origin);
  assert.equal(final.reserves.length, 2);
  assert.equal(final.pools.reserved, foreign.total.offset + final.reserves[0].offset);
  assert.equal(final.pools.ceiling, final.pools.reserved + final.pools.available);
  const assigned = await page.locator('[data-certificate]').getAttribute('data-certificate');
  return { first: foreign.id, balance: final.pools.available, assigned };
}
