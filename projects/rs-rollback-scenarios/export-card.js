// Export a scenario as a 1200x630 PNG card (drawn at 2x on a canvas, no dependencies).
// describeChanges() and describeRemaining() must be updated whenever an option is added to
// PROPOSED in rules.js.
import { PROPOSED, OOP_START, encodeScenario } from './rules.js';
import { COLOURS, fmt } from './rs-map.js';

const W = 1200, H = 630, SCALE = 2;
const GOOD = { light: '#1a8f63', dark: '#3dc08f' };
const BAD = { light: '#c24a1c', dark: '#ee7a4b' };
// jdawangHelpers branding: the paper, ink and border of theme_jd(), the header of
// opt_stylize_jd() and the CAPTION_COE credit. Data colours stay those of the maps.
const BRAND = {
  light: { paper: '#f4eff2', ink: '#663f5f', header: '#663f5f', title: '#ffffff', subtitle: '#eadde7', rule: '#c4a0be' },
  dark: { paper: '#1e1e1e', ink: '#d4b0cc', header: '#4a2d47', title: '#d4b0cc', subtitle: '#d4b0cc', rule: '#5c4257' },
};
const CREDIT = 'Jacob Dawang, City of Edmonton Open Data';
const FONT = '"Source Sans Pro", sans-serif';

// The transit areas as one row: what the proposal counts and what the scenario counts, one
// area per line, with the differences in bold. Returns null if nothing differs.
function describeTransit(s) {
  const P = PROPOSED;
  const keys = ['lrt', 'ta', 'ms', 'fstops', 'froutes', 'nc'];
  if (s.lrt) keys.push('lrtR', 'future');
  if (keys.every((k) => s[k] === P[k])) return null;
  const lines = (items) => items.flatMap((item, k) => (k ? [{ t: '\n' }, ...item] : item));
  const plain = (t) => ({ t });
  const bold = (t) => ({ t, b: true });
  const before = [
    [plain(`LRT stations within ${P.lrtR}m, incl. under construction`)],
    [plain('Former transit avenues')],
    [plain('Former Main Streets overlay')],
  ];
  const after = [
    !s.lrt ? [bold('No LRT stations')] : [
      plain('LRT stations within '), s.lrtR === P.lrtR ? plain(`${s.lrtR}m`) : bold(`${s.lrtR}m`),
      s.future === P.future ? plain(', incl. under construction') : bold(', open only'),
    ],
    [s.ta ? plain('Former transit avenues') : bold('No former transit avenues')],
    [s.ms ? plain('Former Main Streets overlay') : bold('No Main Streets overlay')],
  ];
  if (s.fstops) after.push([bold(`Frequent bus stops within ${s.fR}m`)]);
  if (s.froutes) after.push([bold('Frequent bus routes (150m)')]);
  if (s.nc) after.push([bold(s.ncMin === 2 ? 'Primary corridors, major nodes, Centre City' : 'City Plan nodes and corridors')]);
  return ['Transit areas', lines(before), lines(after)];
}

// Every setting that differs from the proposed amendments, as [rule, proposal, scenario] rows.
// Sub-options are skipped while their parent is off, as in the form.
export function describeChanges(s) {
  const P = PROPOSED;
  const out = [];
  const change = (what, from, to) => out.push([what, from, to]);
  const cap = (n) => (n ? `${n} homes` : 'No cap');
  const lot = (x) => (x.site ? `${x.site}m² per ${x.sitePer ? 'dwelling' : 'principal dwelling'}` : 'No minimum');
  const transit = describeTransit(s);
  if (transit) out.push(transit);
  if (s.ban !== P.ban) change('Rowhouses and apartments outside former RF3', 'Banned', 'Allowed');
  else if (s.ban && s.rowTransit !== P.rowTransit) change('Rowhouses and apartments in transit areas', 'Banned outside former RF3', `Allowed, ${s.rowCap ? `up to ${s.rowCap} homes` : 'no unit cap'}`);
  if (s.cap !== P.cap) change('Unit cap per lot', cap(P.cap), cap(s.cap));
  if (s.site !== P.site || (s.site && s.sitePer !== P.sitePer)) change('Minimum lot area', lot(P), lot(s));
  if (s.parking !== P.parking) change('Parking minimums', 'Required', 'None');
  if (s.redesign !== P.redesign) change('Blocked projects', 'Counted as lost', 'Redesigned to fit the rules');
  return out;
}

// The proposal's new restrictions that the scenario still applies
export function describeRemaining(s) {
  const out = [];
  if (s.ban) out.push(`No rowhouses or apartments outside former RF3${s.rowTransit ? ' and transit' : ''} areas`);
  if (s.ban && s.rowTransit && s.rowCap) out.push(`Rowhouses in transit areas capped at ${s.rowCap} homes`);
  if (s.cap) out.push(`Cap of ${s.cap} homes per lot (former RF3 rowhouses exempt)`);
  if (s.site) out.push(`Lot area of at least ${s.site}m² per ${s.sitePer ? 'dwelling, suites included' : 'principal dwelling'}`);
  if (s.parking) out.push('Parking minimums: 1 space per home, less in transit areas');
  if (s.ban || s.cap) out.push('Single detached only in Lee Ridge and Dunluce');
  return out;
}

// Word-wrap a string, or a list of { t, b } runs (b = bold), into lines of runs.
// "\n" forces a new line. Sets ctx.font.
function wrap(ctx, content, maxWidth, size, font) {
  const runs = typeof content === 'string' ? [{ t: content }] : content;
  const width = (parts) => parts.reduce((w, p) => {
    ctx.font = `${p.b ? 700 : 400} ${size}px ${font}`;
    return w + ctx.measureText(p.t).width;
  }, 0);
  const lines = [];
  let line = [], word = [];
  const endWord = () => {
    if (!word.length) return;
    // A space between two bold words is bold too
    const space = line.length ? [{ t: ' ', b: line.at(-1).b && word[0].b }] : [];
    if (line.length && width([...line, ...space, ...word]) > maxWidth) { lines.push(line); line = word; }
    else line.push(...space, ...word);
    word = [];
  };
  for (const { t, b = false } of runs) {
    for (const part of t.split(/( |\n)/)) {
      if (part === ' ') endWord();
      else if (part === '\n') { endWord(); lines.push(line); line = []; }
      else if (part) word.push({ t: part, b });
    }
  }
  endWord();
  if (line.length) lines.push(line);
  return lines;
}

const pct = (x) => (100 * x).toFixed(1) + '%';

export async function drawScenarioCard({ scenario, sum, baseSum, saved, cov, covBase, br, asOf, theme }) {
  // Load both weights: the page may not have used them yet
  await Promise.all([400, 700].map((w) => document.fonts?.load(`${w} 16px ${FONT}`)));
  const dark = theme === 'dark';
  const c = COLOURS[theme];
  const fg = dark ? '#eeeeee' : '#222222';
  const muted = dark ? '#a8a8a8' : '#666666';
  const brand = BRAND[theme];
  const rule = brand.rule;
  const font = FONT;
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

  ctx.fillStyle = brand.paper;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = brand.header;
  ctx.fillRect(0, 0, W, 126);

  const since = scenario.from === OOP_START ? 'July 2020' : 'January 2024';
  text('My Edmonton zoning rollback scenario', 48, 66, 38, { weight: 700, colour: brand.title });
  text(`Backyard houses and plexes on RS land, permits since ${since}`, 48, 101, 20, { colour: brand.subtitle });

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
      lines = items.map((t) => wrap(ctx, t, width - 16, size, font));
      const height = lines.reduce((h, l) => h + l.length * size * 1.25 + 5, 0);
      if (height <= bottom - top) break;
    }
    let y = top + size;
    for (const [k, item] of lines.entries()) {
      // Keep a line free for the "more" note unless this is the last item
      const room = k === lines.length - 1 ? 0 : size * 1.25;
      if (y + (item.length - 1) * size * 1.25 + room > bottom) { text(`+ ${lines.length - k} more`, x + 16, y, size, { colour: muted }); return; }
      text('•', x, y, size, { colour: muted });
      for (const ln of item) {
        let dx = x + 16;
        for (const p of ln) {
          text(p.t, dx, y, size, { weight: p.b ? 700 : 400 });
          dx += ctx.measureText(p.t).width;
        }
        y += size * 1.25;
      }
      y += 5;
    }
  };
  // Changes as a table, stepping the type size down until it fits
  const table = (rows, x, widths, top, bottom) => {
    const gap = 10;
    const xs = widths.map((_, k) => x + widths.slice(0, k).reduce((a, b) => a + b + gap, 0));
    const right = xs.at(-1) + widths.at(-1);
    let size, cells, heights;
    for (size of [15, 14, 13, 12, 11]) {
      cells = rows.map((row) => row.map((v, k) => wrap(ctx, v, widths[k], size, font)));
      heights = cells.map((row) => Math.max(...row.map((l) => l.length)) * size * 1.22 + 8);
      if (26 + heights.reduce((a, b) => a + b, 0) <= bottom - top) break;
    }
    ['Rule', 'Proposal', 'Your scenario'].forEach((h, k) => text(h, xs[k], top + 14, 14, { weight: 700, colour: brand.ink }));
    let y = top + 22;
    for (const [j, row] of cells.entries()) {
      ctx.fillStyle = rule;
      ctx.fillRect(x, y, right - x, 1);
      const room = j === cells.length - 1 ? 0 : size * 1.5;
      if (y + heights[j] + room > bottom) { text(`+ ${cells.length - j} more`, x, y + size + 5, size, { colour: muted }); return; }
      row.forEach((lines, k) => lines.forEach((ln, i) => {
        let dx = xs[k];
        for (const p of ln) {
          const weight = p.b || k === 0 ? 700 : 400;
          text(p.t, dx, y + 3 + size + i * size * 1.22, size, { weight, colour: k === 1 ? muted : fg });
          dx += ctx.measureText(p.t).width;
        }
      }));
      y += heights[j];
    }
  };
  const heading = (t, x) => text(t, x, 276, 19, { weight: 700, colour: brand.ink });
  const changes = describeChanges(scenario);
  heading('Changes from the proposal', 48);
  if (changes.length) table(changes, 48, [112, 148, 176], 286, H - 66);
  else text('Nothing: the City\u2019s proposed amendments', 48, 307, 17, { colour: muted });
  const remaining = describeRemaining(scenario);
  heading('Proposed rules that remain', 524);
  if (remaining.length) bullets(remaining, 524, 244, 290, H - 70);
  else text('None', 524, 307, 17, { colour: muted });

  // Mini waterfall: what the proposal blocks, less homes added back, plus newly blocked
  const wx = 796, ww = W - 48 - wx;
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
  text('jacobdawang.com/projects/rs-rollback-scenarios', 48, H - 28, 18, { weight: 700, colour: brand.ink });
  text(`${CREDIT}, permits through ${asOf}`, W - 48, H - 28, 18, { colour: muted, align: 'right' });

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
