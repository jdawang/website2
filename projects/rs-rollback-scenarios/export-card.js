// Export a scenario as a 1200x630 PNG card (drawn at 2x on a canvas, no dependencies).
// describeChanges() and describeRemaining() must be updated whenever an option is added to
// PROPOSED in rules.js.
import { PROPOSED, OOP_START, encodeScenario } from './rules.js';
import { COLOURS, fmt } from './rs-map.js';

const W = 1200, H = 630, SCALE = 2;
const GOOD = { light: '#1a8f63', dark: '#3dc08f' };
const BAD = { light: '#c24a1c', dark: '#ee7a4b' };

// Every setting that differs from the proposed amendments, as "what: proposal → scenario".
// Sub-options are skipped while their parent is off, as in the form.
export function describeChanges(s) {
  const P = PROPOSED;
  const out = [];
  const change = (what, from, to) => out.push(`${what}: ${from} → ${to}`);
  const cap = (n) => (n ? `${n} homes` : 'none');
  const lot = (x) => (x.site ? `${x.site} m² per ${x.sitePer ? 'dwelling' : 'principal dwelling'}` : 'none');
  const nodes = s.ncMin === 2 ? 'primary corridors, major nodes, Centre City' : 'all';
  if (s.lrt !== P.lrt) change('LRT transit areas', `within ${P.lrtR} m`, 'not counted');
  else if (s.lrt) {
    if (s.lrtR !== P.lrtR) change('LRT transit area', `${P.lrtR} m`, `${s.lrtR} m`);
    if (s.future !== P.future) change('Stations under construction', 'counted', 'not counted');
  }
  if (s.ta !== P.ta) change('Former transit avenues', 'transit area', 'not counted');
  if (s.ms !== P.ms) change('Former Main Streets overlay', 'transit area', 'not counted');
  if (s.fstops !== P.fstops) change('Frequent bus stops', 'not counted', `transit area within ${s.fR} m`);
  if (s.froutes !== P.froutes) change('Frequent bus routes', 'not counted', 'transit area within 150 m');
  if (s.nc !== P.nc) change('City Plan nodes and corridors', 'not counted', `transit area (${nodes})`);
  if (s.ban !== P.ban) change('Rowhouse and apartment ban', 'on', 'off');
  else if (s.ban && s.rowTransit !== P.rowTransit) change('Rowhouses in transit areas', 'banned outside former RF3', s.rowCap ? `up to ${s.rowCap} homes` : 'allowed, no cap');
  if (s.cap !== P.cap) change('Unit cap', cap(P.cap), cap(s.cap));
  if (s.site !== P.site || (s.site && s.sitePer !== P.sitePer)) change('Minimum lot area', lot(P), lot(s));
  if (s.parking !== P.parking) change('Parking minimums', 'on', 'none');
  if (s.redesign !== P.redesign) change('Blocked projects', 'dropped', 'redesigned to fit the rules');
  return out;
}

// The proposal's new restrictions that the scenario still applies
export function describeRemaining(s) {
  const out = [];
  if (s.ban) out.push(`No rowhouses or apartments outside former RF3${s.rowTransit ? ' and transit' : ''} areas`);
  if (s.ban && s.rowTransit && s.rowCap) out.push(`Rowhouses in transit areas capped at ${s.rowCap} homes`);
  if (s.cap) out.push(`Cap of ${s.cap} homes per lot (former RF3 rowhouses exempt)`);
  if (s.site) out.push(`Lot area of at least ${s.site} m² per ${s.sitePer ? 'dwelling, suites included' : 'principal dwelling'}`);
  if (s.parking) out.push('Parking minimums: 1 space per home, less in transit areas');
  if (s.ban || s.cap) out.push('Single detached only in Lee Ridge and Dunluce');
  return out;
}

function wrap(ctx, text, maxWidth) {
  const lines = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(next).width > maxWidth) { lines.push(line); line = word; } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

const pct = (x) => (100 * x).toFixed(1) + '%';

export async function drawScenarioCard({ scenario, sum, baseSum, saved, cov, covBase, br, asOf, theme }) {
  await document.fonts?.ready;
  const dark = theme === 'dark';
  const c = COLOURS[theme];
  const fg = dark ? '#eeeeee' : '#222222';
  const muted = dark ? '#a8a8a8' : '#666666';
  const rule = dark ? '#444444' : '#d4d4d4';
  const font = getComputedStyle(document.body).fontFamily || 'sans-serif';
  const canvas = document.createElement('canvas');
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  const ctx = canvas.getContext('2d');
  ctx.scale(SCALE, SCALE);
  ctx.textBaseline = 'alphabetic';
  const text = (t, x, y, size, { weight = 400, colour = fg, align = 'left' } = {}) => {
    ctx.font = `${weight} ${size}px ${font}`;
    ctx.fillStyle = colour;
    ctx.textAlign = align;
    ctx.fillText(t, x, y);
  };

  ctx.fillStyle = dark ? '#1b1b1b' : '#ffffff';
  ctx.fillRect(0, 0, W, H);

  const since = scenario.from === OOP_START ? 'July 2020' : 'January 2024';
  text('My Edmonton zoning rollback scenario', 48, 70, 38, { weight: 700 });
  text(`Backyard houses and plexes on RS land, permits since ${since}`, 48, 104, 20, { colour: muted });
  ctx.fillStyle = rule;
  ctx.fillRect(48, 126, W - 96, 1);

  // Top: three stats
  const sign = saved > 0 ? '+' : saved < 0 ? '−' : '';
  const savedColour = saved > 0 ? GOOD[theme] : saved < 0 ? BAD[theme] : fg;
  const stats = [
    ['Blocked homes', fmt(sum.totalLost), BAD[theme], `${pct(sum.totalLost / sum.totalHomes)} of ${fmt(sum.totalHomes)} homes permitted`],
    ['Homes saved vs. the proposed amendments', `${sign}${fmt(Math.abs(saved))}`, savedColour,
      saved > 0 ? `${pct(saved / baseSum.totalLost)} of the ${fmt(baseSum.totalLost)} the proposal blocks`
        : saved < 0 ? `Blocks ${fmt(-saved)} more than the proposal` : 'No change from the proposal'],
    ['RS parcels in a transit area', pct(cov.transit / cov.total), fg, `${pct(covBase.transit / covBase.total)} under the proposal`],
  ];
  stats.forEach(([label, value, colour, sub], k) => {
    const x = 48 + k * 384;
    text(label, x, 154, 17, { colour: muted });
    text(value, x, 202, 46, { weight: 700, colour });
    text(sub, x, 228, 16, { colour: muted });
  });
  ctx.fillStyle = rule;
  ctx.fillRect(48, 246, W - 96, 1);

  // Bulleted list that steps the type size down until it fits
  const bullets = (items, x, width, top, bottom) => {
    let size, lines;
    for (size of [17, 16, 15, 14, 13]) {
      ctx.font = `400 ${size}px ${font}`;
      lines = items.map((t) => wrap(ctx, t, width - 16));
      const height = lines.reduce((h, l) => h + l.length * size * 1.25 + 5, 0);
      if (height <= bottom - top) break;
    }
    let y = top + size;
    for (const [k, item] of lines.entries()) {
      // Keep a line free for the "more" note unless this is the last item
      const room = k === lines.length - 1 ? 0 : size * 1.25;
      if (y + (item.length - 1) * size * 1.25 + room > bottom) { text(`+ ${lines.length - k} more`, x + 16, y, size, { colour: muted }); return; }
      text('•', x, y, size, { colour: muted });
      for (const ln of item) { text(ln, x + 16, y, size); y += size * 1.25; }
      y += 5;
    }
  };
  const heading = (t, x) => text(t, x, 276, 19, { weight: 700 });
  const changes = describeChanges(scenario);
  heading('Changed (proposal → scenario)', 48);
  if (changes.length) bullets(changes, 48, 390, 290, H - 70);
  else text('Nothing: the City\u2019s proposed amendments', 48, 307, 17, { colour: muted });
  const remaining = describeRemaining(scenario);
  heading('New restrictions that remain', 470);
  if (remaining.length) bullets(remaining, 470, 290, 290, H - 70);
  else text('None', 470, 307, 17, { colour: muted });

  // Mini waterfall: what the proposal blocks, less homes added back, plus newly blocked
  const wx = 792, ww = W - 48 - wx;
  heading('Homes blocked', wx);
  const MAX_ADDED = 4;
  let added = br.added;
  if (added.length > MAX_ADDED) {
    added = [...added.slice(0, MAX_ADDED - 1), { label: 'Other changes', homes: added.slice(MAX_ADDED - 1).reduce((n, g) => n + g.homes, 0) }];
  }
  const newly = br.newly.reduce((n, g) => n + g.homes, 0);
  const steps = [{ label: 'Proposed amendments', from: 0, to: br.proposalBlocked, value: fmt(br.proposalBlocked), col: c.proposed }];
  let cursor = br.proposalBlocked;
  for (const g of added) {
    steps.push({ label: g.label, from: cursor - g.homes, to: cursor, value: `−${fmt(g.homes)}`, col: c.saved });
    cursor -= g.homes;
  }
  if (newly) steps.push({ label: 'Newly blocked', from: cursor, to: cursor + newly, value: `+${fmt(newly)}`, col: c.lost });
  steps.push({ label: 'This scenario', from: 0, to: br.stillTotal, value: fmt(br.stillTotal), col: c.lost });
  const scale = (ww - 60) / Math.max(br.proposalBlocked, br.stillTotal, 1);
  steps.forEach((st, k) => {
    const y = 290 + k * 39;
    let size = 14;
    for (ctx.font = `400 ${size}px ${font}`; size > 10 && ctx.measureText(st.label).width > ww; ctx.font = `400 ${--size}px ${font}`);
    text(st.label, wx, y + 13, size, { colour: muted });
    const x = wx + st.from * scale;
    const w = Math.max(2, (st.to - st.from) * scale);
    ctx.fillStyle = st.col;
    ctx.fillRect(x, y + 18, w, 15);
    text(st.value, x + w + 6, y + 31, 15, { weight: 700 });
  });

  ctx.fillStyle = rule;
  ctx.fillRect(48, H - 62, W - 96, 1);
  const hasHash = !!encodeScenario(scenario);
  text(`jacobdawang.com/projects/rs-rollback-scenarios${hasHash ? ' · custom scenario' : ''}`, 48, H - 28, 18, { colour: muted });
  text(`Data: City of Edmonton, permits through ${asOf}`, W - 48, H - 28, 18, { colour: muted, align: 'right' });

  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make image'))), 'image/png'));
}

export const canShareFiles = () => {
  try {
    return !!navigator.canShare?.({ files: [new File([new Blob()], 'x.png', { type: 'image/png' })] });
  } catch { return false; }
};

// Build the card, then download it or open the share sheet
export async function exportScenario(opts, { share = false } = {}) {
  const blob = await drawScenarioCard(opts);
  const hash = encodeScenario(opts.scenario).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
  const file = new File([blob], `rs-scenario-${hash || 'proposed'}.png`, { type: 'image/png' });
  if (share && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'My Edmonton zoning rollback scenario', text: 'My version of the RS amendments:', url: opts.url });
    } catch (e) {
      if (e?.name !== 'AbortError') throw e;
    }
    return;
  }
  const href = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = href;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
