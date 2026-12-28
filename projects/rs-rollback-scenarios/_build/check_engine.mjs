// Re-runs the rs-zone-amendments post's published numbers through ../rules.js.
//   deno run --allow-read check_engine.mjs   (Quarto bundles deno: /opt/quarto/bin/tools/*/deno) or node check_engine.mjs
import { readFileSync } from 'node:fs';
import { bridge, score, summarize, outcomes, coverage, landShares, landCategory, encodeScenario, decodeScenario, LAND_CATEGORIES, PROPOSED, ZBR_START } from '../rules.js';

const d = JSON.parse(readFileSync(new URL('../permits.json', import.meta.url)));
const codes = JSON.parse(readFileSync(new URL('../parcel-codes.json', import.meta.url)));
let failed = 0;
// Cell parcel counts come from parcel points matched to cell codes, so boundary parcels can differ
// slightly from the post's polygon join: allow 0.2%
const near = (label, got, want) => {
  const ok = Math.abs(got - want) <= Math.max(2, 0.002 * want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? ` (post: ${want})` : ` (expected about ${want})`}`);
};
const eq = (label, got, want) => {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (expected ${want})`}`);
};
const lost = (over = {}) => summarize(d, score(d, { ...PROPOSED, ...over })).totalLost;
const run = (over = {}) => summarize(d, score(d, { ...PROPOSED, ...over }));

// Published in the post (as of 2026-12-05 permits)
eq('homes since July 2020', run().totalHomes, 10375);
eq('lost, proposed rules', lost(), 5967);
const r24 = run({ from: ZBR_START });
console.log(`     2024 on share lost: ${(100 * r24.totalLost / r24.totalHomes).toFixed(1)}% (post: 66.8%)`);
eq('2024 on share rounds to 66.8%', (100 * r24.totalLost / r24.totalHomes).toFixed(1), '66.8');
eq('parking alone', lost({ ban: false, cap: 0, site: 0 }), 4626);
eq('no rules', lost({ ban: false, cap: 0, site: 0, parking: false }), 0);
eq('redesign, parking applied, 6 in transit and 4 elsewhere', lost({ redesign: true }), 2415);
// The post's "parking ignored" redesign row (1,191) tests permits with parking but redesigns without it; the
// parking switch turns parking off for both, so it isn't comparable.
eq('all-but-parking since 2024', lost({ from: ZBR_START, parking: false }), 4208);

// Monotonic: any extra transit area, or rowhouses in transit areas, never loses more
const base = lost();
const levers = {
  fstops: { fstops: true }, fstops800: { fstops: true, fR: 800 }, froutes: { froutes: true },
  nc: { nc: true }, nc2: { nc: true, ncMin: 2 }, lrt800: { lrtR: 800 },
  rowTransit: { rowTransit: true }, cap8: { cap: 8 }, site100: { site: 100 },
};
for (const [name, over] of Object.entries(levers)) {
  const l = lost(over);
  const ok = l <= base;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} lever ${name}: ${l} lost (saves ${base - l})`);
}
const everything = lost({ fstops: true, froutes: true, nc: true, rowTransit: true, lrtR: 800 });
console.log(`     all transit levers + rowhouses in transit: ${everything} lost`);

// With nothing else changed, rowTransit only changes permits that are in transit
const a = score(d, PROPOSED), b = score(d, { ...PROPOSED, rowTransit: true });
let stray = 0;
for (let i = 0; i < a.kept.length; i++) if (a.kept[i] !== b.kept[i] && !a.transit[i]) stray++;
eq('rowTransit changes only in-transit permits', stray, 0);

// Coverage: proposed scenario
const c = coverage(codes, PROPOSED);
eq('RF3 parcels (rowhouses allowed, proposed)', c.rowhouses, 18002);
console.log(`     transit share of RS parcels, proposed: ${(100 * c.transit / c.total).toFixed(1)}%; with frequent bus: ${(100 * coverage(codes, { ...PROPOSED, fstops: true, froutes: true }).transit / c.total).toFixed(1)}%`);

// Land map: the proposed scenario must reproduce the post's category table (tbl-categories)
const cells = JSON.parse(readFileSync(new URL('../land-cells.geojson', import.meta.url))).features.map((f) => f.properties);
const L = landShares(cells, PROPOSED);
const pctOf = (k) => (100 * L.ha[k] / L.totalHa).toFixed(1);
const post = [ // [category, share of RS land %, parcels]
  [0, '81.1', 116954], [1, '8.2', 11359], [3, '7.6', 12862], [4, '0.0', 1], [5, '3.0', 5139], [7, '0.1', 92],
];
for (const [k, share, parcels] of post) {
  eq(`land share, ${LAND_CATEGORIES[k]}`, pctOf(k), share);
  near(`parcels, ${LAND_CATEGORIES[k]}`, L.parcels[k], parcels);
}
eq('categories unused by the proposal are empty', [2, 6].map((k) => L.ha[k]).join(), '0,0');
near('cell parcels add up to the RS parcels', L.totalParcels, 146407);
// Cells and parcel codes use the same logic, so the coverage must agree
near('parcels in transit-category land match parcel-codes coverage',
  cells.reduce((n, c) => n + ([1, 4, 5].includes(landCategory(c, PROPOSED)) ? c.parcels : 0), 0),
  coverage(codes, PROPOSED).transit);
// More transit never moves land into a more restrictive category
for (const [name, over] of Object.entries({ fstops: { fstops: true }, froutes: { froutes: true }, nc: { nc: true }, lrt800: { lrtR: 800 } })) {
  let worse = 0;
  for (const c of cells) if (landCategory(c, { ...PROPOSED, ...over }) < landCategory(c, PROPOSED)) worse++;
  eq(`land lever ${name} never makes a cell more restrictive`, worse, 0);
}
// rowTransit: allowed-rowhouse parcels = RF3 + transit-area parcels outside RF3 and RMH
const rt = landShares(cells, { ...PROPOSED, rowTransit: true });
const allowedParcels = (x) => [3, 4, 5, 6].reduce((n, k) => n + x.parcels[k], 0);
let transitNonRf3 = 0;
for (const c of cells) if (c.base === 0 && [1].includes(landCategory(c, PROPOSED))) transitNonRf3 += c.parcels;
eq('rowTransit adds exactly the transit-area parcels outside RF3', allowedParcels(rt), allowedParcels(L) + transitNonRf3);
near('rowTransit allowed-rowhouse parcels vs parcel-codes coverage', allowedParcels(rt), coverage(codes, { ...PROPOSED, rowTransit: true }).rowhouses);

// Bridge: every home counted once, and the arithmetic ties to summarize()
const sumOf = (xs) => xs.reduce((n, x) => n + x.homes, 0);
const bridgeOf = (over) => {
  const s = { ...PROPOSED, ...over };
  const r = score(d, s), b = score(d, { ...PROPOSED, from: s.from });
  return { br: bridge(d, s, r, b), lost: summarize(d, r).totalLost };
};
const scenarios = {
  proposed: {}, parkingOff: { parking: false }, redesign: { redesign: true },
  busRowTransit: { fstops: true, fR: 800, froutes: true, rowTransit: true },
  dropTaMs: { ta: false, ms: false }, cap8: { cap: 8 }, from2024: { from: ZBR_START, parking: false },
};
for (const [name, over] of Object.entries(scenarios)) {
  const { br, lost: l } = bridgeOf(over);
  eq(`bridge ${name}: still blocked = summarize`, br.stillTotal, l);
  eq(`bridge ${name}: groups sum to still blocked`, sumOf(br.still), l);
  eq(`bridge ${name}: proposal - added + newly = still`, br.proposalBlocked - sumOf(br.added) + sumOf(br.newly), l);
}
eq('bridge parking off adds back 1,759 as one group', JSON.stringify(bridgeOf({ parking: false }).br.added.map((x) => [x.label, x.homes])), JSON.stringify([['Parking off', 1759]]));
eq('bridge redesign leaves 2,415', bridgeOf({ redesign: true }).br.stillTotal, 2415);
eq('bridge cap 8 alone adds back 0', sumOf(bridgeOf({ cap: 8 }).br.added), 0);
eq('bridge dropping TA+MS newly blocks 99', sumOf(bridgeOf({ ta: false, ms: false }).br.newly), 99);
eq('bridge frequent bus + rowTransit adds back 3,642', sumOf(bridgeOf(scenarios.busRowTransit).br.added), 3642);

// rowTransit does nothing while the ban is off
eq('rowTransit is ignored when the ban is off', lost({ ban: false, rowTransit: true }), lost({ ban: false }));

// rowCap: the cap stays on the rowhouses rowTransit adds, not on the former RF3 areas
eq('rowTransit capped at 6', lost({ rowTransit: true, rowCap: 6 }), 5855);
for (const k of ['cap', 'rowCap']) {
  const over = (v) => lost({ rowTransit: true, [k]: v });
  const runs = [6, 8, 0].map(over);
  console.log(`     ${k} 6, 8, none: ${runs.join(', ')} lost`);
  eq(`raising ${k} never loses more`, runs.every((x, j) => !j || x <= runs[j - 1]), true);
}
eq('rowCap does nothing without rowTransit', lost({ rowCap: 6 }), lost());
eq('rowCap still applies with no main cap', lost({ rowTransit: true, rowCap: 6, cap: 0 }) > lost({ rowTransit: true, cap: 0 }), true);
eq('link rowCap round trip', decodeScenario(encodeScenario({ ...PROPOSED, rowTransit: true, rowCap: 8 })).rowCap, 8);
eq('bridge rowCap: still blocked = summarize', bridgeOf({ rowTransit: true, rowCap: 6 }).br.stillTotal, 5855);

// Site area per dwelling (suites and backyard houses counted), 2024 on
for (const [site, want] of [[75, 171], [50, 45]]) {
  const r = score(d, { ...PROPOSED, site, sitePer: 1 });
  let homes = 0, early = 0;
  for (let i = 0; i < r.mask.length; i++) {
    if (!(r.mask[i] & 4)) continue;
    homes += d.homes[i];
    if (d.ym[i] < ZBR_START) early++;
  }
  eq(`homes failing ${site} m2 per dwelling`, homes, want);
  eq(`no permit before 2024 fails ${site} m2 per dwelling`, early, 0);
  for (const redesign of [false, true]) {
    const { br, lost: l } = bridgeOf({ site, sitePer: 1, redesign });
    const tag = `bridge site ${site}${redesign ? ' redesign' : ''}`;
    eq(`${tag}: still blocked = summarize`, br.stillTotal, l);
    eq(`${tag}: proposal - added + newly = still`, br.proposalBlocked - sumOf(br.added) + sumOf(br.newly), l);
    console.log(`     ${tag}: ${l} lost; added ${JSON.stringify(br.added.map((x) => [x.label, x.homes]))}; newly ${JSON.stringify(br.newly.map((x) => [x.label, x.homes]))}`);
  }
  const link = decodeScenario(encodeScenario({ ...PROPOSED, site, sitePer: 1 }));
  eq(`link site=${site} per dwelling round trip`, `${link.site},${link.sitePer}`, `${site},1`);
}

// Outcomes: with redesign, every home the scenario adds back is "saved" (outcome 1), none is orange
{
  const sc = { ...PROPOSED, redesign: true };
  const r = score(d, sc), b = score(d, PROPOSED), o = outcomes(d, r, b);
  let savedHomes = 0, orangeButGained = 0;
  for (let i = 0; i < o.length; i++) {
    const gain = r.kept[i] - b.kept[i];
    if (o[i] === 1) savedHomes += gain;
    if (o[i] === 2 && gain > 0) orangeButGained++;
  }
  eq('redesign: outcome 1 covers every home added back', savedHomes, lost() - lost({ redesign: true }));
  eq('redesign: no permit that gains homes is blocked', orangeButGained, 0);
  const big = score(d, { ...PROPOSED, redesign: true, cap: 0 });
  let over = 0;
  for (let i = 0; i < big.kept.length; i++) if (big.mask[i] !== 0 && big.kept[i] > 6) over++;
  eq('a redesigned project keeps at most 6 homes, even with no cap', over, 0);
}

// Shareable links: round trip, and values the menus don't offer fall back to the proposal
{
  const sc = { ...PROPOSED, fstops: true, fR: 800, cap: 0, site: 100, from: ZBR_START, ban: false, rowTransit: true };
  const back = { ...PROPOSED, ...decodeScenario(encodeScenario(sc)) };
  eq('link round trip', JSON.stringify(back), JSON.stringify({ ...sc, rowTransit: false }));
  for (const bad of ['cap=3', 'lrtR=500', 'from=202001', 'site=200', 'ncMin=9']) {
    eq(`link ${bad} is ignored`, JSON.stringify(decodeScenario(`#${bad}`)), '{}');
  }
}

process.exit(failed ? 1 : 0);
