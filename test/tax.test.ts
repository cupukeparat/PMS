import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyTaxes } from '../src/tax.ts';

const rules = [
  { id: 's', name: 'Service', rateBp: 1000, compound: false },
  { id: 'p', name: 'Pajak', rateBp: 1000, compound: true },
];
test('service 10% lalu pajak 10% dari harga + service', () => {
  const t = applyTaxes(500_000, rules, false);
  assert.deepEqual([t.net, t.taxes[0]!.amount, t.taxes[1]!.amount, t.total], [500_000, 50_000, 55_000, 605_000]);
});
test('harga termasuk pajak: total sama persis dan komponennya pas', () => {
  assert.equal(applyTaxes(605_000, rules, true).net, 500_000);
  for (let price = 0; price < 3000; price++) {
    const t = applyTaxes(price, rules, true);
    assert.equal(t.net + t.taxes.reduce((s, l) => s + l.amount, 0), price);
    assert.ok(t.net >= 0);
  }
});
