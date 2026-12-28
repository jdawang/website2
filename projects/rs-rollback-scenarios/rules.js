// Rules engine for the zoning rollback scenario explorer.
//
// A port of test_permits() and redesign_permits() in
// blog/2026/rs-zone-amendments/index.qmd. Keep the two in step: _build/check_engine.mjs
// re-runs the post's published numbers through this file.
//
// `d` is permits.json (columnar arrays); `s` is a scenario (see PROPOSED).

const PARKING_SITE_MIN = 4; // spaces assumed per site, at least
const PARKING_PER_HOME = 0.48; // ... or this per home, if more
export const ZBR_START = 202401; // RS Zone in effect (Zoning Bylaw 20001)
export const OOP_START = 202007; // open option parking

// Reason bits in score().mask
const FAIL_USE = 1;
const FAIL_CAP = 2;
const FAIL_SITE = 4;
const FAIL_PARKING = 8;
export const REASONS = [
  [FAIL_PARKING, 'Parking'],
  [FAIL_USE, 'Rowhouse ban'],
  [FAIL_SITE, 'Site area'],
  [FAIL_CAP, 'Unit cap'],
];

// The City's proposed amendments. cap and site of 0 switch that rule's limit off.
export const PROPOSED = Object.freeze({
  from: OOP_START, // first month counted (YYYYMM)
  // transit areas
  lrt: true, lrtR: 600, // open LRT stations
  future: true, // stations under construction, same radius
  ta: true, // former transit avenues (Appendix IV, 150 m)
  ms: true, // former Main Streets overlay
  fstops: false, fR: 600, // frequent bus stops, as if they were stations
  froutes: false, // frequent bus routes (150 m), as if they were transit avenues
  nc: false, ncMin: 1, // City Plan nodes and corridors (1 = all, 2 = primary corridors and major nodes)
  // rules
  ban: true, // rowhouse and apartment ban outside the former RF3 areas
  rowTransit: false, // ... except inside transit areas
  rowCap: 0, // with rowTransit: unit cap on the rowhouses and apartments it adds (0 = no cap)
  cap: 6, // homes per lot (0 = no cap)
  site: 150, // m2 of lot per unit for duplex, row and multi-unit (0 = off)
  sitePer: 0, // unit counted: 0 = principal dwellings, 1 = every dwelling (suites and backyard houses too)
  parking: true, // parking minimums
  redesign: false, // blocked projects are redesigned to the most homes the rules allow
});

// The values each menu offers. Link values outside these fall back to the proposal.
export const OPTIONS = Object.freeze({
  from: [OOP_START, ZBR_START],
  lrtR: [400, 600, 800],
  fR: [400, 600, 800],
  ncMin: [1, 2],
  rowCap: [6, 8, 0],
  cap: [6, 8, 0],
  site: [150, 100, 75, 50, 0],
  sitePer: [0, 1],
});

function inTransit(d, i, s) {
  return (
    (s.lrt && d.d_lrt[i] <= s.lrtR) ||
    (s.lrt && s.future && d.d_lrtf[i] <= s.lrtR) ||
    (s.ta && d.ta[i] === 1) ||
    (s.ms && d.ms[i] === 1) ||
    (s.fstops && d.d_fs[i] <= s.fR) ||
    (s.froutes && d.fr[i] === 1) ||
    (s.nc && d.nc[i] >= s.ncMin)
  );
}

function parkingRequired(principal, accessory, transit, isRow, isMulti, app2) {
  let rate = 1;
  if (transit) {
    if (isRow) rate = app2 ? 0.5 : 1;
    else if (isMulti) rate = app2 ? 0.5 : 0.7;
  }
  return principal * rate + accessory * (transit ? 0 : 1);
}
const parkingProvided = (homes) => Math.max(PARKING_SITE_MIN, PARKING_PER_HOME * homes);
const siteNeeded = (s, principal, homes) => s.site * (s.sitePer ? homes : principal);

// Score every permit under scenario `s`.
// Returns { kept: homes that would still be allowed, mask: reasons failed, transit }.
// A permit counts only from s.from on; permits before it keep 0 and 'counted' = 0.
export function score(d, s) {
  const n = d.homes.length;
  const kept = new Int16Array(n);
  const mask = new Uint8Array(n);
  const transitFlag = new Uint8Array(n);
  const counted = new Uint8Array(n);
  const capLimit = s.cap > 0 ? s.cap : Infinity;
  for (let i = 0; i < n; i++) {
    if (d.ym[i] < s.from) continue;
    counted[i] = 1;
    const homes = d.homes[i];
    const principal = d.principal[i];
    const accessory = homes - principal;
    const isRow = d.row[i] === 1;
    const isMulti = d.multi[i] === 1;
    const base = d.base[i];
    const app2 = d.app2[i] === 1;
    const transit = inTransit(d, i, s);
    transitFlag[i] = transit ? 1 : 0;
    const rowMulti = isRow || isMulti;
    // Rowhouses and apartments are allowed in the former RF3 areas, and with
    // rowTransit also in transit areas (never in the former RMH areas). rowTransit
    // only means something while the ban is on. Former RF3 rowhouses are uncapped;
    // those rowTransit adds have their own cap, rowCap, whatever `cap` is.
    const rfLike = base === 1 || (s.ban && s.rowTransit && transit && base === 0);

    let m = 0;
    if (s.ban) {
      const failUse = base === 2 ? !(d.sd[i] === 1 && accessory === 0) : rowMulti && !rfLike;
      if (failUse) m |= FAIL_USE;
    }
    if (base === 2) {
      if (s.cap > 0 && homes > 1) m |= FAIL_CAP;
    } else if (rowMulti && rfLike) {
      // former RF3 is uncapped; rows rowTransit adds take rowCap
      if (base !== 1 && s.rowCap > 0 && homes > s.rowCap) m |= FAIL_CAP;
    } else if (homes > capLimit) {
      m |= FAIL_CAP;
    }
    if (s.site > 0) {
      const lot = d.lot[i];
      const isDuplex = d.duplex[i] === 1;
      if ((rowMulti || isDuplex) && d.ym[i] >= ZBR_START && lot !== null && lot < siteNeeded(s, principal, homes)) m |= FAIL_SITE;
    }
    if (s.parking) {
      const need = parkingRequired(principal, accessory, transit, isRow, isMulti, app2);
      if (parkingProvided(homes) < need - 1e-9) m |= FAIL_PARKING;
    }
    mask[i] = m;

    if (m === 0) {
      kept[i] = homes;
    } else if (s.redesign && base !== 2) {
      kept[i] = redesigned(d, i, s, transit, capLimit);
    }
  }
  return { kept, mask, transit: transitFlag, counted };
}

// A blocked project redesigned as a duplex (2 principal dwellings) plus suites and
// backyard houses: the most homes the cap and the parking minimums allow (at most 6,
// the duplex with a suite and a backyard house on each half). If that form then fails
// site area, it gets 0 where only principal dwellings count, and where every dwelling
// counts it drops homes until the lot is big enough (a duplex at least).
const REDESIGN_MAX = 6;
function redesigned(d, i, s, transit, capLimit) {
  const homes = d.homes[i];
  let h = Math.min(homes, capLimit, REDESIGN_MAX);
  if (s.parking) {
    while (h > 0) {
      const principal = Math.min(h, 2);
      const need = principal + (h - principal) * (transit ? 0 : 1);
      if (need <= parkingProvided(h) + 1e-9) break;
      h--;
    }
  }
  if (h <= 0) return 0;
  const lot = d.lot[i];
  if (s.site > 0 && d.ym[i] >= ZBR_START && lot !== null) {
    if (s.sitePer) {
      while (h >= 2 && lot < siteNeeded(s, 2, h)) h--;
      if (h < 2) return 0;
    } else if (Math.min(h, 2) === 2 && lot < siteNeeded(s, 2, h)) return 0;
  }
  return h;
}

// Totals by project type: homes counted, allowed, and lost.
export function summarize(d, result) {
  const types = d.meta.types.length;
  const homes = new Array(types).fill(0);
  const kept = new Array(types).fill(0);
  for (let i = 0; i < d.homes.length; i++) {
    if (!result.counted[i]) continue;
    homes[d.type[i]] += d.homes[i];
    kept[d.type[i]] += result.kept[i];
  }
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  return { homes, kept, totalHomes: sum(homes), totalKept: sum(kept), totalLost: sum(homes) - sum(kept) };
}

// Per-permit outcome against a baseline run: 0 allowed, 1 saved (this scenario allows
// more of its homes than the baseline, all or some), 2 blocked (still, or newly).
export function outcomes(d, result, base) {
  const out = new Uint8Array(d.homes.length);
  for (let i = 0; i < out.length; i++) {
    if (!result.counted[i]) continue;
    const kept = result.kept[i];
    out[i] = kept > base.kept[i] ? 1 : kept === d.homes[i] ? 0 : 2;
  }
  return out;
}

// ---- RS land: parcels and land cells ---------------------------------------------
// A "code" is one combination of land attributes: base area (0 rest of RS, 1 former
// RF3, 2 former RMH), app2 (former Mature Neighbourhood Overlay), distance buckets
// to LRT, LRT under construction and frequent bus stops (1 = within 400 m, 2 = 600,
// 3 = 800, 4 = further), and flags for the transit avenues (ta), Main Streets (ms),
// frequent routes (fr) and the City Plan nodes and corridors class (nc).
// parcel-codes.json holds a count per code; land-cells.geojson has one polygon per code.
const BUCKET = { 400: 1, 600: 2, 800: 3 };

function codeInTransit(c, s) {
  const lrtB = BUCKET[s.lrtR] ?? 0;
  const fB = BUCKET[s.fR] ?? 0;
  return !!(
    (s.lrt && c.b_lrt <= lrtB) ||
    (s.lrt && s.future && c.b_lrtf <= lrtB) ||
    (s.ta && c.ta === 1) ||
    (s.ms && c.ms === 1) ||
    (s.fstops && c.b_fs <= fB) ||
    (s.froutes && c.fr === 1) ||
    (s.nc && c.nc >= s.ncMin)
  );
}

// Land categories, ordered from most to least restrictive. The proposed amendments
// use 0, 1, 3, 4 and 5, the five categories of the post's land map.
export const LAND_CATEGORIES = [
  'Rowhouses banned · 1 parking space per home',
  'Rowhouses banned · 1 space per home, none for suites',
  'Rowhouses banned · no minimum parking',
  'Rowhouses allowed · 1 parking space per home',
  'Rowhouses allowed · spaces per home: rowhouses 1, apartments 0.7, suites 0',
  'Rowhouses allowed · spaces per home: rowhouses and apartments 0.5, suites 0',
  'Rowhouses allowed · no minimum parking',
  'Former RMH (Lee Ridge, Dunluce) · single detached only',
];
export const RMH_CATEGORY = 7;

export function landCategory(c, s) {
  // The former RMH areas stay single detached only until both the ban and the cap are off
  if (c.base === 2 && (s.ban || s.cap > 0)) return RMH_CATEGORY;
  const transit = codeInTransit(c, s);
  const allowed = !s.ban || c.base === 1 || (s.rowTransit && transit && c.base === 0);
  if (!s.parking) return allowed ? 6 : 2;
  if (!transit) return allowed ? 3 : 0;
  if (!allowed) return 1;
  return c.app2 === 1 ? 5 : 4;
}

const rowAt = (codes, j) => ({
  base: codes.base[j], app2: codes.app2[j], b_lrt: codes.b_lrt[j], b_lrtf: codes.b_lrtf[j],
  b_fs: codes.b_fs[j], ta: codes.ta[j], ms: codes.ms[j], fr: codes.fr[j], nc: codes.nc[j],
});

// Share of RS parcels in a transit area and where rowhouses are allowed, from
// parcel-codes.json (one row per distinct combination of parcel attributes).
export function coverage(codes, s) {
  let total = 0, transit = 0, rowhouses = 0;
  for (let j = 0; j < codes.n.length; j++) {
    const k = codes.n[j];
    const c = rowAt(codes, j);
    total += k;
    if (codeInTransit(c, s)) transit += k;
    const cat = landCategory(c, s);
    if (cat >= 3 && cat <= 6) rowhouses += k;
  }
  return { total, transit, rowhouses };
}

// Hectares and parcels per land category. `props` is a list of land cell
// properties (area_ha, parcels and the code columns).
export function landShares(props, s) {
  const ha = new Array(LAND_CATEGORIES.length).fill(0);
  const parcels = new Array(LAND_CATEGORIES.length).fill(0);
  for (const c of props) {
    const k = landCategory(c, s);
    ha[k] += c.area_ha;
    parcels[k] += c.parcels;
  }
  return { ha, parcels, totalHa: ha.reduce((a, b) => a + b, 0), totalParcels: parcels.reduce((a, b) => a + b, 0) };
}

// ---- shareable links ------------------------------------------------------------
// The URL hash holds only what differs from PROPOSED, e.g. #fstops=1&fR=800
export function encodeScenario(s) {
  const parts = [];
  for (const k of Object.keys(PROPOSED)) {
    if (k === 'rowTransit' && !s.ban) continue; // ignored while the ban is off
    if (k === 'rowCap' && !(s.ban && s.rowTransit)) continue; // nothing to cap
    if (k === 'sitePer' && !s.site) continue; // ignored with no minimum
    if (s[k] !== PROPOSED[k]) parts.push(`${k}=${typeof s[k] === 'boolean' ? (s[k] ? 1 : 0) : s[k]}`);
  }
  return parts.join('&');
}

export function decodeScenario(hash) {
  const out = {};
  for (const part of String(hash).replace(/^#/, '').split('&')) {
    const [k, v] = part.split('=');
    if (!(k in PROPOSED) || v === undefined) continue;
    if (typeof PROPOSED[k] === 'boolean') out[k] = v === '1';
    else if (Number.isFinite(Number(v)) && (OPTIONS[k] ?? [Number(v)]).includes(Number(v))) out[k] = Number(v);
  }
  return out;
}

// ---- bridge: homes added back and homes still blocked ---------------------------------
// Each home is counted once. Added back: homes allowed here but blocked by the proposal,
// grouped by the scenario changes that cleared the rules they failed. Newly blocked:
// allowed by the proposal, blocked here. Still blocked: grouped by the exact rules failed.
export const REDESIGNED = 'Redesigned';
const CHANGE_ORDER = [
  'Parking off', 'Larger transit area (less parking)', 'Rowhouse ban off', 'Rowhouses in transit areas',
  'No unit cap', 'Cap raised', 'No site area minimum', 'Site area per dwelling', 'Site area lowered',
];

const maskName = (m) => REASONS.filter(([b]) => m & b).map(([, n]) => n).join(' + ');

function clearedBy(d, i, s, cleared) {
  const out = new Set();
  if (cleared & FAIL_PARKING) out.add(s.parking ? 'Larger transit area (less parking)' : 'Parking off');
  if (cleared & FAIL_USE) out.add(s.ban ? 'Rowhouses in transit areas' : 'Rowhouse ban off');
  if (cleared & FAIL_CAP) {
    out.add(s.cap === 0 ? 'No unit cap' : d.homes[i] <= s.cap ? 'Cap raised' : 'Rowhouses in transit areas');
  }
  if (cleared & FAIL_SITE) {
    out.add(s.site === 0 ? 'No site area minimum' : s.sitePer ? 'Site area per dwelling' : 'Site area lowered');
  }
  return CHANGE_ORDER.filter((c) => out.has(c)).join(' + ');
}

export function bridge(d, s, result, base) {
  const added = new Map(), newly = new Map(), still = new Map();
  const bump = (m, k, homes) => {
    const e = m.get(k) ?? { label: k, homes: 0, permits: 0 };
    e.homes += homes;
    e.permits += 1;
    m.set(k, e);
  };
  let proposalBlocked = 0, stillTotal = 0;
  for (let i = 0; i < d.homes.length; i++) {
    if (!result.counted[i]) continue;
    proposalBlocked += d.homes[i] - base.kept[i];
    const gain = result.kept[i] - base.kept[i];
    if (gain > 0) {
      const label = result.mask[i] !== 0 ? REDESIGNED : clearedBy(d, i, s, base.mask[i] & ~result.mask[i]) || 'Other';
      bump(added, label, gain);
    } else if (gain < 0) {
      // A permit the proposal allowed can lose homes two ways: it drops out of a transit
      // area and fails parking, or it has too little lot once every dwelling counts
      const failed = result.mask[i] & ~base.mask[i];
      const bySite = s.sitePer && s.site > 0 && !(failed & FAIL_PARKING);
      bump(newly, bySite ? 'Site area per dwelling' : 'Smaller transit area (more parking)', -gain);
    }
    const lost = d.homes[i] - result.kept[i];
    if (lost > 0) {
      bump(still, maskName(result.mask[i]) || 'Other', lost);
      stillTotal += lost;
    }
  }
  const list = (m) => [...m.values()].sort((a, b) => b.homes - a.homes);
  return { proposalBlocked, added: list(added), newly: list(newly), still: list(still), stillTotal };
}
