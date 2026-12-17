// Land and building view: controls, colors, summary and CSV export.
// Loaded after the main script in index.html and after lb-model.js.
const LB = (() => {
  const M = LBModel;
  const $ = id => document.getElementById(id);
  const state = {
    data: null, index: null, T: null,
    baseline: 'a3', blend: 50, ratio: 100, color: 'share',
    totals: null, rates: null, byCat: null, byCra: null, movers: null,
  };
  const GRAY = [150, 150, 150];
  // Land share ramp: blue where buildings hold the value, orange where land does.
  const SHARE_RAMP = [[33, 96, 160], [120, 170, 205], [238, 238, 230], [235, 170, 95], [176, 88, 20]];
  const DOWN = [55, 105, 185], UP = [200, 65, 50], NEUTRAL = [238, 238, 230];
  const DOWNTOWN = { center: [-81.6585, 30.3265], zoom: 14, pitch: 55, bearing: -15 };
  const rgb = c => `rgb(${c.join(',')})`;
  const mills = x => x === null ? 'n/a' : x.toFixed(4);
  const sign = x => x > 0 ? '+' : x < 0 ? '−' : '';
  const pct = x => { if (x === null || !isFinite(x)) return 'n/a'; const v = Math.round(x * 10) / 10; return `${sign(v)}${Math.abs(v).toFixed(1)}%`; };
  const signedMoney = x => { const v = Math.round(x); return `${sign(v)}${fmtMoney(Math.abs(v))}`; };

  async function ensure() {
    if (!state.data) {
      let d;
      try { d = await readGzip('data/landbldg-2025.json.gz'); }
      catch (error) { throw new Error('Land and building data has not been built yet. Run build_lb.py (see README).'); }
      state.index = new Map(d.ids.map((id, i) => [id, i]));
      state.T = new Float64Array(d.ids.length);
      state.data = d;
    }
    recompute();
  }

  // Countywide totals, rates and group tables. Runs on every control change.
  function recompute() {
    const d = state.data;
    if (!d) return;
    const n = d.ids.length, scale = d.scale.L;
    let land = 0, building = 0;
    for (let i = 0; i < n; i++) {
      const t = M.baselineTaxable(d.av[i], d.tv[i], d.hx[i], state.baseline);
      state.T[i] = t;
      const l = t * d.L[i] / scale;
      land += l; building += t - l;
    }
    state.totals = { land, building, taxable: land + building };
    state.rates = M.solve(land, building, state.ratio / 100);
    const blank = () => ({ n: 0, taxable: 0, land: 0, current: 0, next: 0 });
    const byCat = Object.fromEntries(CATEGORIES.map(c => [c.key, blank()]));
    const byCra = (d.cras || []).map(blank);
    const movers = { up: 0, down: 0, same: 0, untaxed: 0 };
    for (let i = 0; i < n; i++) {
      const t = state.T[i];
      if (!(t > 0)) { movers.untaxed++; continue; }
      const b = M.bill(t, d.L[i] / scale, state.rates);
      if (b.change > 0.5) movers.up++; else if (b.change < -0.5) movers.down++; else movers.same++;
      const groups = [byCat[dorCategory(String(d.u[i] * 100))]];
      if (d.c && d.c[i]) groups.push(byCra[d.c[i] - 1]);
      for (const g of groups) { g.n++; g.taxable += t; g.land += b.land; g.current += b.current; g.next += b.next; }
    }
    state.byCat = byCat; state.byCra = byCra; state.movers = movers;
  }

  function record(pid) {
    const d = state.data, i = d ? state.index.get(pid) : undefined;
    if (i === undefined) return null;
    const share = d.L[i] / d.scale.L;
    return { i, share, taxable: state.T[i], homestead: d.hx[i] > 0, bill: M.bill(state.T[i], share, state.rates) };
  }

  function metric(d) {
    const r = record(d.i);
    if (!r) return 0;
    const v = M.blended(r.taxable, r.share, state.blend);
    return currentMetric === 'per_acre' ? (d.a > 0 ? v / d.a : 0) : v;
  }

  function diverging(value, limit) {
    if (value === null) return GRAY;
    const t = Math.min(1, Math.abs(value) / limit), end = value < 0 ? DOWN : UP;
    return NEUTRAL.map((v, k) => Math.round(v + (end[k] - v) * t));
  }

  function color(d) {
    if (state.color === 'category') return categoryColor(d.u);
    const r = record(d.i);
    if (!r) return GRAY;
    if (state.color === 'share') return lerpColor(r.share, SHARE_RAMP);
    if (state.color === 'pct') return diverging(r.bill.changePct, 50);
    return diverging(r.bill.change, 5000);
  }

  function tooltip(object, cat) {
    const r = record(object.i);
    const head = `<b>2025 · ${object.i}</b><br><b>${cat}</b> <span style="opacity:.8">(DOR ${object.u || 'n/a'})</span><br>`;
    if (!r) return head + 'No land and building record for this parcel.';
    return head +
      `<b>Taxable value:</b> ${fmtMoney(Math.round(r.taxable))}${r.homestead ? ' <span style="opacity:.8">(homestead)</span>' : ''}<br>` +
      `<b>Land:</b> ${fmtMoney(Math.round(r.bill.land))} <span style="opacity:.8">(${Math.round(r.share * 100)}%)</span><br>` +
      `<b>Buildings:</b> ${fmtMoney(Math.round(r.bill.building))}<br>` +
      `<b>City tax now:</b> ${fmtMoney(Math.round(r.bill.current))}<br>` +
      `<b>City tax at these rates:</b> ${fmtMoney(Math.round(r.bill.next))} ` +
      `<span style="opacity:.8">(${signedMoney(r.bill.change)}, ${pct(r.bill.changePct)})</span>`;
  }

  function description() {
    return state.baseline === 'a3'
      ? '2025 taxable value split into land and buildings, with the 2028 homestead exemption applied.'
      : '2025 taxable value (TV_NSD) split into land and buildings.';
  }

  function blendLabel() {
    const b = state.blend;
    if (b === 50) return 'land and buildings';
    if (b === 0) return 'land only';
    if (b === 100) return 'buildings only';
    return b < 50 ? `land, plus ${Math.round(b * 2)}% of buildings` : `buildings, plus ${Math.round((100 - b) * 2)}% of land`;
  }

  function summary() {
    const el = $('summary'), s = state, r = s.rates;
    if (!s.data || !r) { el.textContent = ''; return; }
    const row = (a, b, cls = '') => `<div class="row ${cls}"><span>${a}</span><b>${b}</b></div>`;
    const groupRow = (label, g) => g.n ? `<tr><th scope="row">${label}</th><td>${Math.round(100 * g.land / g.taxable)}%</td>` +
      `<td>${signedMoney(g.next - g.current)}</td><td>${pct(100 * (g.next / g.current - 1))}</td></tr>` : '';
    const taxed = s.movers.up + s.movers.down + s.movers.same;
    el.innerHTML =
      `<div class="muted">Countywide, ${taxed.toLocaleString()} parcels with taxable value. ` +
      `${s.movers.untaxed.toLocaleString()} more have none.</div>` +
      row('Taxable value', fmtMoney(s.totals.taxable)) +
      row('Share held in land', `${(100 * s.totals.land / s.totals.taxable).toFixed(1)}%`) +
      row('Land rate (mills)', mills(r.landRate)) +
      row('Building rate (mills)', mills(r.buildingRate)) +
      row('Levy raised (unchanged)', fmtMoney(r.levy), 'muted') +
      row('Bills going up / down', `${s.movers.up.toLocaleString()} / ${s.movers.down.toLocaleString()}`) +
      (r.capExceeded ? `<div class="lbWarn" role="note">The land rate is above ${M.CONFIG.millageCap} mills, the cap this model assumes.</div>` : '') +
      `<table class="lbTable"><caption>Change in city levy by land use</caption>` +
      `<thead><tr><th scope="col">Land use</th><th scope="col">Land share</th><th scope="col">Change</th><th scope="col">%</th></tr></thead><tbody>` +
      CATEGORIES.map(c => groupRow(c.label, s.byCat[c.key])).join('') +
      s.byCra.map((g, k) => groupRow(`CRA: ${s.data.cras[k]}`, g)).join('') +
      `</tbody></table>`;
  }

  function legend() {
    const gradient = state.color !== 'category';
    $('legendGradient').style.display = gradient ? '' : 'none';
    $('legendCategory').style.display = '';
    $('comparisonNote').hidden = true;
    const scale = document.querySelector('#legend .scale');
    const set = (title, ramp, ticks) => {
      $('legendTitle').innerHTML = `<b>${title}</b>`;
      scale.style.background = `linear-gradient(to right,${ramp.map(rgb).join(',')})`;
      $('legendTicks').innerHTML = ticks.map(t => `<span>${t}</span>`).join('');
    };
    if (state.color === 'share') set('Land share of taxable value', SHARE_RAMP, ['0% (all building)', '50%', '100% (all land)']);
    else if (state.color === 'pct') set('Change in city tax bill', [DOWN, NEUTRAL, UP], ['−50% or more', '0%', '+50% or more']);
    else if (state.color === 'dollars') set('Change in city tax bill', [DOWN, NEUTRAL, UP], ['−$5k or more', '$0', '+$5k or more']);
  }

  // Show or hide the controls that belong to this view.
  function chrome() {
    const on = viewMode === 'lb';
    if (on === !$('lbControls').hidden) return;
    $('lbControls').hidden = !on;
    document.body.classList.toggle('lb', on);
    $('timeline').hidden = on;
    for (const id of ['fieldSelect', 'colorSelect']) $(id).closest('label').hidden = on;
    if (on) {
      document.querySelector('#metricSelect option[value=value]').textContent = 'Total taxable value';
      document.querySelector('#metricSelect option[value=per_acre]').textContent = 'Taxable value / acre';
    } else {
      $('fieldSelect').dispatchEvent(new Event('change'));
    }
  }

  function refresh() {
    recompute();
    $('yearDescription').textContent = description();
    legend(); renderCategoryLegend(); rebuildLayer();
  }

  function download(name, lines) {
    const url = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'text/csv' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const tag = () => `${state.baseline}_ratio${state.ratio}`;

  function parcelCsv() {
    const d = state.data, scale = d.scale.L;
    const lines = ['parcel_id,dor_uc,land_use,homestead,cra,land_share,taxable_value,taxable_land,taxable_building,tax_current,tax_new,change_dollars,change_pct'];
    for (let i = 0; i < d.ids.length; i++) {
      const b = M.bill(state.T[i], d.L[i] / scale, state.rates);
      const cat = CATEGORIES[CAT_INDEX[dorCategory(String(d.u[i] * 100))]].label;
      const cra = d.c && d.c[i] ? d.cras[d.c[i] - 1] : '';
      lines.push([d.ids[i], d.u[i], `"${cat}"`, d.hx[i] > 0 ? 1 : 0, `"${cra.replace(/"/g, '""')}"`, (d.L[i] / scale).toFixed(4),
        Math.round(state.T[i]), Math.round(b.land), Math.round(b.building), b.current.toFixed(2), b.next.toFixed(2),
        b.change.toFixed(2), b.changePct === null ? '' : b.changePct.toFixed(2)].join(','));
    }
    download(`duval_land_building_parcels_${tag()}.csv`, lines);
  }

  function summaryCsv() {
    const r = state.rates;
    const lines = ['group,parcels_with_taxable_value,taxable_value,taxable_land,land_share,levy_current,levy_new,change_dollars,change_pct'];
    const add = (label, g) => lines.push([`"${label}"`, g.n, Math.round(g.taxable), Math.round(g.land),
      g.taxable > 0 ? (g.land / g.taxable).toFixed(4) : '', g.current.toFixed(2), g.next.toFixed(2),
      (g.next - g.current).toFixed(2), g.current > 0 ? (100 * (g.next / g.current - 1)).toFixed(2) : ''].join(','));
    CATEGORIES.forEach(c => add(c.label, state.byCat[c.key]));
    state.byCra.forEach((g, k) => add(`CRA: ${state.data.cras[k]}`, g));
    lines.push('', 'setting,value', `baseline,${state.baseline === 'a3' ? 'Amendment 3 exemption (2028)' : '2025 roll as certified'}`,
      `building_rate_share_of_land_rate,${state.ratio}%`, `current_rate_mills,${M.CONFIG.millage}`,
      `land_rate_mills,${mills(r.landRate)}`, `building_rate_mills,${mills(r.buildingRate)}`, `source,${state.data.source}`);
    download(`duval_land_building_summary_${tag()}.csv`, lines);
  }

  function wire() {
    $('lbBaseline').addEventListener('change', e => { state.baseline = e.target.value; refresh(); });
    $('lbColor').addEventListener('change', e => { state.color = e.target.value; refresh(); });
    const blend = $('lbBlend'), ratio = $('lbRatio');
    // Labels follow the thumb. The map repaints when the slider is released.
    blend.addEventListener('input', () => { state.blend = Number(blend.value); $('lbBlendVal').textContent = blendLabel(); });
    blend.addEventListener('change', refresh);
    ratio.addEventListener('input', () => { state.ratio = Number(ratio.value); $('lbRatioVal').textContent = `${state.ratio}%`; });
    ratio.addEventListener('change', refresh);
    $('lbZoom').addEventListener('click', () => map.flyTo(DOWNTOWN));
    $('lbCsvParcels').addEventListener('click', () => state.data && parcelCsv());
    $('lbCsvSummary').addEventListener('click', () => state.data && summaryCsv());
    // Offer this view only when its data file has been published.
    const option = document.querySelector('#viewSelect option[value=lb]');
    option.hidden = option.disabled = true;
    fetch('data/landbldg-2025.json.gz', { method: 'HEAD' }).then(res => {
      if (!res.ok) return;
      option.hidden = option.disabled = false;
      if (new URLSearchParams(location.search).get('view') === 'lb') {
        $('viewSelect').value = 'lb';
        $('viewSelect').dispatchEvent(new Event('change'));
      }
    }).catch(() => {});
  }
  wire();

  return { ensure, metric, color, tooltip, description, summary, legend, chrome, state };
})();
