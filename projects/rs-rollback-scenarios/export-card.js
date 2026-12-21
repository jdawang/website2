// Export a scenario as a 1200x630 PNG card (drawn at 2x on a canvas, no dependencies).
// describeChanges() must gain a line whenever a new option is added to PROPOSED in rules.js.
import { PROPOSED, OOP_START, encodeScenario } from './rules.js';
import { COLOURS, fmt } from './rs-map.js';

const W = 1200, H = 630, SCALE = 2;
const GOOD = { light: '#1a8f63', dark: '#3dc08f' };
const BAD = { light: '#c24a1c', dark: '#ee7a4b' };

// Plain-language lines for every setting that differs from the proposed amendments.
// Sub-options are skipped while their parent is off, as in the form.
export function describeChanges(s) {
  const P = PROPOSED;
  const out = [];
  if (s.lrt !== P.lrt) out.push('LRT stations no longer count as transit areas');
  else if (s.lrt) {
    if (s.lrtR !== P.lrtR) out.push(`LRT transit area: ${s.lrtR} m (proposal ${P.lrtR} m)`);
    if (s.future !== P.future) out.push('Stations under construction left out of transit areas');
  }
  if (s.ta !== P.ta) out.push('Former transit avenues no longer count as transit areas');
  if (s.ms !== P.ms) out.push('Former Main Streets overlay no longer counts as a transit area');
  if (s.fstops !== P.fstops) out.push(`Frequent bus stops within ${s.fR} m count as transit areas`);
  if (s.froutes !== P.froutes) out.push('Frequent bus routes (150 m) count as transit areas');
  if (s.nc !== P.nc) out.push(s.ncMin === 2 ? 'Primary corridors, major nodes and Centre City count as transit areas' : 'City Plan nodes and corridors count as transit areas');
  if (s.ban !== P.ban) out.push('No rowhouse and apartment ban');
  else if (s.ban && s.rowTransit !== P.rowTransit) out.push('Rowhouses and apartments allowed in transit areas');
  if (s.cap !== P.cap) out.push(s.cap === 0 ? 'No unit cap (proposal 6 homes)' : `Unit cap of ${s.cap} homes`);
  if (s.site !== P.site) out.push(s.site === 0 ? 'No minimum lot area per dwelling' : `Lot area per dwelling: ${s.site} m² (proposal ${P.site} m²)`);
  if (s.parking !== P.parking) out.push('No parking minimums');
  if (s.redesign !== P.redesign) out.push('Blocked projects redesigned to the most homes the rules allow');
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

  // Left: three stats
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
    const y = 160 + k * 135;
    text(label, 48, y + 22, 19, { colour: muted });
    text(value, 48, y + 76, 56, { weight: 700, colour });
    text(sub, 48, y + 104, 19, { colour: muted });
  });

  // Right: changes and a mini bridge
  const rx = 560, rw = W - 48 - rx;
  text('Changes from the proposed amendments', rx, 180, 22, { weight: 700 });
  const changes = describeChanges(scenario);
  ctx.font = `400 20px ${font}`;
  let y = 214;
  if (!changes.length) {
    text('None: the City\u2019s proposed amendments', rx, y, 20, { colour: muted });
    y += 28;
  } else {
    const MAX_LINES = 7;
    let used = 0, shown = 0;
    for (const item of changes) {
      const lines = wrap(ctx, item, rw - 22);
      if (used + lines.length > MAX_LINES) break;
      text('•', rx, y, 20, { colour: muted });
      for (const ln of lines) { text(ln, rx + 22, y, 20); y += 27; }
      used += lines.length;
      shown++;
    }
    if (shown < changes.length) { text(`+ ${changes.length - shown} more changes`, rx + 22, y, 20, { colour: muted }); y += 27; }
  }

  // Mini bridge: proposal vs. this scenario, bars on one scale
  const by = 470;
  const max = Math.max(br.proposalBlocked, br.stillTotal, 1);
  const bars = [['Proposal blocks', br.proposalBlocked, c.proposed], ['This scenario blocks', br.stillTotal, c.lost]];
  bars.forEach(([label, v, col], k) => {
    const yy = by + k * 46;
    text(label, rx, yy + 8, 18, { colour: muted });
    const barX = rx + 190, barW = rw - 190 - 90;
    ctx.fillStyle = col;
    ctx.fillRect(barX, yy - 12, Math.max(2, (v / max) * barW), 24);
    text(fmt(v), barX + Math.max(2, (v / max) * barW) + 8, yy + 8, 19, { weight: 700 });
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
