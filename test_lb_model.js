// Run with: node test_lb_model.js
const assert = require('assert');
const M = require('./lb-model.js');
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} != ${b}`);
let n = 0;
const test = (name, fn) => { fn(); n++; console.log('ok  ' + name); };

test('land share is clamped and handles missing just value', () => {
  near(M.landShare(50, 200), 0.25);
  near(M.landShare(300, 200), 1);
  near(M.landShare(0, 200), 0);
  near(M.landShare(10, 0), 1);
});

test('split is proportional and adds back to taxable value', () => {
  const s = M.split(120000, 0.3);
  near(s.land, 36000); near(s.building, 84000); near(s.land + s.building, 120000);
});

test('blend slider ends and middle', () => {
  near(M.blended(100, 0.3, 0), 30);
  near(M.blended(100, 0.3, 50), 100);
  near(M.blended(100, 0.3, 100), 70);
  near(M.blended(100, 0.3, 25), 30 + 0.5 * 70);
  near(M.blended(100, 0.3, 75), 0.5 * 30 + 70);
});

test('Amendment 3 baseline replaces the old homestead exemption', () => {
  // Homestead, AV 400k, old exemption 50,722, no other exemptions.
  near(M.baselineTaxable(400000, 349278, 50722, 'a3'), 150000);
  // Same parcel with a 5,000 other exemption keeps it.
  near(M.baselineTaxable(400000, 344278, 50722, 'a3'), 145000);
  // Assessed below the exemption: nothing left to tax.
  near(M.baselineTaxable(180000, 129278, 50722, 'a3'), 0);
  // Non-homestead and roll mode are unchanged.
  near(M.baselineTaxable(400000, 400000, 0, 'a3'), 400000);
  near(M.baselineTaxable(400000, 349278, 50722, 'roll'), 349278);
});

test('ratio 1 reproduces the current uniform rate', () => {
  const r = M.solve(3e9, 7e9, 1);
  near(r.landRate, M.CONFIG.millage); near(r.buildingRate, M.CONFIG.millage);
  const b = M.bill(200000, 0.2, r);
  near(b.change, 0, 1e-9); near(b.next, b.current);
});

test('rates are revenue neutral at every ratio', () => {
  const parcels = [[250000, 0.2], [90000, 1], [1200000, 0.05], [40000, 0.6], [0, 0.5]];
  let L = 0, B = 0;
  for (const [t, s] of parcels) { const x = M.split(t, s); L += x.land; B += x.building; }
  for (const ratio of [0, 0.1, 0.5, 0.75, 1, 1.5]) {
    const r = M.solve(L, B, ratio);
    const total = parcels.reduce((sum, [t, s]) => sum + M.bill(t, s, r).next, 0);
    near(total, r.levy, 1e-9);
    near(r.buildingRate, ratio * r.landRate);
  }
});

test('ratio 0 is a pure land tax', () => {
  const r = M.solve(3e9, 7e9, 0);
  near(r.buildingRate, 0); near(r.landRate, M.CONFIG.millage / 0.3);
  assert.strictEqual(r.capExceeded, true);
  near(M.bill(100000, 0, r).next, 0);
});

test('break-even land share equals the countywide land share', () => {
  const r = M.solve(3e9, 7e9, 0.4);
  near(M.bill(500000, M.breakEvenShare(r), r).change, 0, 1e-9);
  assert.ok(M.bill(500000, 0.5, r).change > 0);
  assert.ok(M.bill(500000, 0.1, r).change < 0);
});

test('a building exemption of share s matches ratio 1 - s', () => {
  // Exempt 40% of every building, then raise one rate to hold revenue.
  const L = 3e9, B = 7e9, s = 0.4;
  const ubeRate = M.CONFIG.millage * (L + B) / (L + (1 - s) * B);
  const r = M.solve(L, B, 1 - s);
  near(r.landRate, ubeRate); near(r.buildingRate, ubeRate * (1 - s));
});

test('no taxable base returns a safe result', () => {
  const r = M.solve(0, 5e9, 0);
  assert.strictEqual(r.ok, false);
  near(M.bill(100000, 0.2, r).change, 0);
});

console.log(`\n${n} tests passed`);
