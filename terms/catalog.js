const funds = {
  brook: { title: '溪桥县', annual: { 2027: 400000, 2028: 340000, 2029: 110000 } },
  field: { title: '田港县', annual: { 2027: 250000, 2028: 205000, 2029: 90000 } },
};
const products = {
  evenly: { title: '常月等本', style: 'amortized', apr: 480, arrangement: 75, monthly: 0,
    minimum: 6, maximum: 24, minAmount: 1000000, maxAmount: 12000000 },
  seasonal: { title: '季末多还', style: 'quarterly', apr: 525, arrangement: 35, monthly: 2300,
    minimum: 6, maximum: 24, minAmount: 1200000, maxAmount: 12000000 },
  bridge: { title: '周转到期还本', style: 'balloon', apr: 660, arrangement: 25, monthly: 1300,
    minimum: 3, maximum: 12, minAmount: 1000000, maxAmount: 6500000 },
};
const policies = {
  reopen: { title: '门店更新', monthlyRate: 4200, monthlyCap: 21000, annualCap: 126000,
    minTerm: 6, end: '2029-04', uses: ['upgrade', 'opening'] },
  stock: { title: '节令备货', monthlyRate: 3000, monthlyCap: 15500, annualCap: 85000,
    minTerm: 3, end: '2028-12', uses: ['seasonal'] },
};
export const uses = Object.freeze({
  upgrade: '门店设备更新', opening: '新开门店', seasonal: '节令备货',
});

function map(content) {
  return new Map(Object.entries(content).map(([id, item]) => [
    id, Object.freeze({ id, ...item }),
  ]));
}

for (const item of Object.values(funds)) Object.freeze(item.annual);
for (const item of Object.values(policies)) Object.freeze(item.uses);
const depot = map(funds);
const types = map(products);
const schemes = map(policies);

export const county = id => depot.get(id);
export const product = id => types.get(id);
export const policy = id => schemes.get(id);

export function directory() {
  return { counties: [...depot.values()], products: [...types.values()],
    policies: [...schemes.values()], uses };
}
