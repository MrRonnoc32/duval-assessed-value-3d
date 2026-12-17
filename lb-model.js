// Land and building model for the Duval 3D assessed value map.
// Pure functions, no DOM. Loads in the browser (window.LBModel) and in Node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LBModel = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Every value marked VERIFY is a working assumption, not a confirmed figure.
  const CONFIG = {
    year: 2025,
    // VERIFY: City of Jacksonville general services district millage, 2025.
    // Percent changes do not depend on this number. Dollar amounts do.
    millage: 11.3169,
    // VERIFY: combined city and county cap for consolidated Jacksonville.
    // Used only to raise a warning. It does not limit the solved rates.
    millageCap: 20,
    // Amendment 3 (HJR 1-F), fully phased in on January 1, 2028: up to
    // $250,000 of assessed value exempt from non-school levies.
    // VERIFY: the model assumes this REPLACES the two existing non-school
    // homestead exemptions (EXMPT_01 and EXMPT_02) and that every other
    // exemption stays as it is on the 2025 roll.
    homesteadExemption: 250000,
  };

  const clamp01 = x => Math.min(1, Math.max(0, x));

  // Land share of just value. Parcels with no just value, or with land value
  // above just value, count as all land.
  function landShare(landValue, justValue) {
    if (!(justValue > 0)) return 1;
    if (!(landValue > 0)) return 0;
    return clamp01(landValue / justValue);
  }

  // Non-school taxable value under the chosen baseline.
  //   av     AV_NSD, non-school assessed value
  //   tv     TV_NSD, non-school taxable value on the roll
  //   hxOld  existing homestead exemption counted against non-school levies
  //   mode   'roll' keeps TV_NSD; 'a3' swaps in the Amendment 3 exemption
  function baselineTaxable(av, tv, hxOld, mode, config) {
    const cfg = config || CONFIG;
    if (mode === 'roll' || !(hxOld > 0)) return Math.max(0, tv);
    const other = Math.max(0, av - tv - hxOld);
    const hxNew = Math.min(cfg.homesteadExemption, av);
    return Math.max(0, av - hxNew - other);
  }

  // Exemptions and caps follow the land share, so taxable value splits the
  // same way just value does.
  function split(taxable, share) {
    const land = taxable * clamp01(share);
    return { land, building: taxable - land };
  }

  // Blend slider: 0 shows land only, 50 shows both, 100 shows buildings only.
  function blendWeights(position) {
    const b = Math.min(100, Math.max(0, position));
    return { land: Math.min(1, (100 - b) / 50), building: Math.min(1, b / 50) };
  }

  function blended(taxable, share, position) {
    const s = split(taxable, share), w = blendWeights(position);
    return w.land * s.land + w.building * s.building;
  }

  // Revenue-neutral rates. ratio = building rate / land rate.
  // Rates are in mills (dollars per $1,000 of taxable value).
  function solve(totalLand, totalBuilding, ratio, config) {
    const cfg = config || CONFIG;
    const r = Math.max(0, ratio);
    const base = totalLand + totalBuilding;
    const levy = cfg.millage * base / 1000;
    const weighted = totalLand + r * totalBuilding;
    if (!(weighted > 0)) {
      return { ok: false, levy, landRate: null, buildingRate: null, ratio: r, capExceeded: false };
    }
    const landRate = cfg.millage * base / weighted;
    const buildingRate = r * landRate;
    return {
      ok: true, levy, landRate, buildingRate, ratio: r,
      landShare: base > 0 ? totalLand / base : null,
      capExceeded: Math.max(landRate, buildingRate) > cfg.millageCap,
    };
  }

  function bill(taxable, share, rates, config) {
    const cfg = config || CONFIG;
    const s = split(taxable, share);
    const current = cfg.millage * taxable / 1000;
    const next = rates && rates.ok
      ? (rates.landRate * s.land + rates.buildingRate * s.building) / 1000
      : current;
    return {
      land: s.land, building: s.building, current, next,
      change: next - current,
      changePct: current > 0 ? 100 * (next / current - 1) : null,
    };
  }

  // The land share at which a parcel's bill does not change. Parcels with a
  // higher land share pay more, parcels with a lower one pay less.
  function breakEvenShare(rates) {
    return rates && rates.ok ? rates.landShare : null;
  }

  return { CONFIG, landShare, baselineTaxable, split, blendWeights, blended, solve, bill, breakEvenShare };
});
