// MapLibre maps for the zoning rollback scenario explorer: one for permits, one for
// RS land categories. Needs the maplibregl global (loaded by a script tag in
// index.qmd). Basemap handling follows projects/infill-dashboard/infill-map.js, which
// this deliberately copies rather than shares so that page stays untouched.
import { REASONS, LAND_CATEGORIES, RMH_CATEGORY, landCategory } from './rules.js';

// Three outcome hues, the infill dashboard's validated CVD-safe set for map dots
// in light and dark. Allowed = blue, saved by the scenario = green, lost = orange.
export const COLOURS = {
  light: { allowed: '#2a78d6', saved: '#1baf7a', lost: '#eb6834', ring: '#ffffff', rs: '#d4d0d4', lrt: '#2b2b2b', bus: '#6b5b4b', proposed: '#8f7c8b', scenario: '#b63679' },
  dark: { allowed: '#3987e5', saved: '#199e70', lost: '#d95926', ring: '#1b1b1b', rs: '#3a363b', lrt: '#f0f0ee', bus: '#c9bba9', proposed: '#8f7c8b', scenario: '#f2645c' },
};

// Land categories form one ordered scale (restrictive to permissive), coloured with the
// viridis magma scale the post's figures use (theme_jd: magma(n, begin = 0.15, end = 0.85)),
// dark = most restrictive. The five categories the proposed amendments use are exactly
// magma(5, 0.15, 0.85); the two that only appear when parking is switched off sit
// between and after them. Each category keeps its colour whatever the scenario.
// The last entry is the former RMH, in grey.
const MAGMA = ['#251256', '#6e1e81', '#912b81', '#b63679', '#f2645c', '#feb77e', '#fde6a8'];
export const LAND_COLOURS = {
  light: [...MAGMA, '#a8a8a8'],
  dark: [...MAGMA, '#6d6d6d'],
};

const STYLES = {
  light: ['https://tiles.openfreemap.org/styles/positron', 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json'],
  dark: ['https://tiles.openfreemap.org/styles/dark', 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'],
};

const isNarrow = () => window.matchMedia('(max-width: 820px)').matches;
const nf = new Intl.NumberFormat('en-CA');
export const fmt = (n) => nf.format(Math.round(n));
export const plural = (n, word) => `${fmt(n)} ${word}${Math.round(n) === 1 ? '' : 's'}`;
const DEFAULT_VIEW = () => ({ center: [-113.5, 53.54], zoom: isNarrow() ? 9.6 : 10.4 });

// A MapLibre map with the light/dark basemap, its fallback provider, and the
// controls. `addOverlay(map, theme)` runs after every (re)load of the style.
function baseMap(container, theme, addOverlay) {
  let usedFallback = 0;
  let current = theme;
  const map = new maplibregl.Map({ container, style: STYLES[current][0], ...DEFAULT_VIEW(), attributionControl: false });
  map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: 'Permits and zoning: City of Edmonton' }));
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.on('error', (e) => {
    // Basemap server down: fall back to the second provider once
    const url = e?.error?.url || '';
    if (usedFallback === 0 && /openfreemap/.test(url) && !map.isStyleLoaded()) {
      usedFallback = 1;
      map.setStyle(STYLES[current][1], { diff: false });
    }
  });
  map.on('style.load', () => {
    addOverlay(map, current);
  });
  return {
    map,
    setTheme(t) {
      if (t === current) return;
      current = t;
      map.setStyle(STYLES[t][usedFallback], { diff: false });
    },
    destroy: () => map.remove(),
  };
}

// First symbol (label) layer: overlays go beneath it so place names stay readable
const firstLabel = (map) => map.getStyle().layers.find((l) => l.type === 'symbol')?.id;

// LRT lines and stops, and the frequent bus lines: shared by both maps
function addTransitLayers(map, files, c, before) {
  map.addSource('lrt-lines', { type: 'geojson', data: files['lrt-lines.geojson'] });
  map.addSource('lrt', { type: 'geojson', data: files['lrt.geojson'] });
  map.addSource('fbus-lines', { type: 'geojson', data: files['fbus-lines.geojson'] });
  map.addLayer({
    id: 'fbus-lines', type: 'line', source: 'fbus-lines', layout: { visibility: 'none' },
    paint: { 'line-color': c.bus, 'line-width': 1.4, 'line-dasharray': [2, 1] },
  }, before);
  map.addLayer({
    id: 'lrt-lines', type: 'line', source: 'lrt-lines',
    paint: { 'line-color': ['get', 'colour'], 'line-width': 2.5, 'line-dasharray': ['case', ['==', ['get', 'kind'], 'existing'], ['literal', [1, 0]], ['literal', [2, 1.5]]] },
  }, before);
  map.addLayer({
    id: 'lrt', type: 'circle', source: 'lrt',
    paint: { 'circle-radius': 3, 'circle-color': c.ring, 'circle-stroke-color': c.lrt, 'circle-stroke-width': 1.5 },
  }, before);
}

const showFrequentBus = (map, s) => map.getLayer('fbus-lines') && map.setLayoutProperty('fbus-lines', 'visibility', s.fstops || s.froutes ? 'visible' : 'none');

function popupContent(lines) {
  const el = document.createElement('div');
  el.className = 'rs-popup';
  lines.forEach(([text, cls, tag]) => {
    const n = document.createElement(tag || 'div');
    n.textContent = text;
    if (cls) n.className = cls;
    el.appendChild(n);
  });
  return el;
}

// ---- permit map ---------------------------------------------------------------
export function createPermitMap(container, theme, d, files) {
  let state = null; // last update
  let popup = null;

  // Static permit points; outcome properties are filled in by update()
  const features = [];
  for (let i = 0; i < d.homes.length; i++) {
    features.push({
      type: 'Feature',
      properties: { i, homes: d.homes[i], o: 3 },
      geometry: { type: 'Point', coordinates: [d.x0 + d.x[i] / d.s, d.y0 + d.y[i] / d.s] },
    });
  }
  const permitData = { type: 'FeatureCollection', features };

  function apply(map) {
    if (!state || !map.getLayer('permits')) return;
    const { scenario, result, out } = state;
    showFrequentBus(map, scenario);
    for (let i = 0; i < features.length; i++) {
      const p = features[i].properties;
      p.o = result.counted[i] ? out[i] : 3;
    }
    map.getSource('permits').setData(permitData);
  }

  const base = baseMap(container, theme, (map, t) => {
    const c = COLOURS[t];
    const before = firstLabel(map);
    map.addSource('rs', { type: 'geojson', data: files['rs-land.geojson'] });
    map.addLayer({ id: 'rs-fill', type: 'fill', source: 'rs', paint: { 'fill-color': c.rs, 'fill-opacity': 0.8 } }, before);
    addTransitLayers(map, files, c, before);
    map.addSource('permits', { type: 'geojson', data: permitData });
    map.addLayer({
      id: 'permits', type: 'circle', source: 'permits', filter: ['!=', ['get', 'o'], 3],
      layout: { 'circle-sort-key': ['-', 0, ['get', 'homes']] },
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['get', 'homes'], 1, 3, 8, 8],
        'circle-color': ['match', ['get', 'o'], 0, c.allowed, 1, c.saved, c.lost],
        'circle-opacity': 0.8,
        'circle-stroke-color': c.ring,
        'circle-stroke-width': 0.6,
      },
    }, before);
    apply(map);
  });
  const { map } = base;

  map.on('click', 'permits', (e) => {
    const i = e.features[0].properties.i;
    if (!state) return;
    const { result, out } = state;
    const failed = REASONS.filter(([bit]) => result.mask[i] & bit).map(([, label]) => label);
    const status = ['Allowed', 'Saved by this scenario', 'Blocked'][out[i]];
    const homes = d.homes[i];
    const kept = result.kept[i];
    const month = new Date(Math.floor(d.ym[i] / 100), (d.ym[i] % 100) - 1, 1).toLocaleDateString('en-CA', { month: 'short', year: 'numeric' });
    const lines = [
      [`${d.meta.types[d.type[i]]}, ${homes} home${homes === 1 ? '' : 's'}`, '', 'strong'],
      [`${d.meta.neighbourhoods[d.nb[i]] ?? 'Unknown neighbourhood'} · ${month}`, 'rs-muted'],
      [`${status}${kept > 0 && kept < homes ? ` (${kept} of ${homes} homes allowed)` : ''}`],
    ];
    if (failed.length) lines.push([`Fails: ${failed.join(', ')}`, 'rs-muted']);
    lines.push([result.transit[i] ? 'In a transit area' : 'Not in a transit area', 'rs-muted']);
    popup?.remove();
    popup = new maplibregl.Popup({ maxWidth: '260px', offset: 8 }).setLngLat(e.lngLat).setDOMContent(popupContent(lines)).addTo(map);
  });
  map.on('mouseenter', 'permits', () => (map.getCanvas().style.cursor = 'pointer'));
  map.on('mouseleave', 'permits', () => (map.getCanvas().style.cursor = ''));

  return {
    ...base,
    update(next) {
      state = next;
      popup?.remove(); // its outcome may have changed
      apply(map);
    },
    destroy() {
      popup?.remove();
      base.destroy();
    },
  };
}

// ---- land map -----------------------------------------------------------------
// `cells` is land-cells.geojson, parsed: one polygon per combination of land
// attributes. The geometry never changes: each scenario change only recolours it, with
// a paint expression that maps each cell to its land category (landCategory(), the same
// function that counts the parcels).
export function createLandMap(container, theme, cells, files) {
  let scenario = null;
  let popup = null;
  let cats = null; // land category per cell, for the current scenario
  let catKey = ''; // cats as a string, to skip identical repaints
  let ramp = LAND_COLOURS[theme];
  const data = {
    type: 'FeatureCollection',
    features: cells.features.map((f, j) => ({ ...f, properties: { ...f.properties, cid: j } })),
  };

  const colours = () => {
    const ids = ramp.map(() => []);
    cats?.forEach((k, j) => ids[k].push(j));
    const arms = ids.flatMap((list, k) => (list.length ? [list, ramp[k]] : []));
    const fallback = ramp[RMH_CATEGORY];
    return arms.length ? ['match', ['get', 'cid'], ...arms, fallback] : fallback;
  };

  function apply(map, force = false) {
    if (!scenario || !map.getLayer('land')) return;
    showFrequentBus(map, scenario);
    const next = data.features.map((f) => landCategory(f.properties, scenario));
    const key = next.join('');
    if (!force && key === catKey) return;
    cats = next;
    catKey = key;
    map.setPaintProperty('land', 'fill-color', colours());
  }

  const base = baseMap(container, theme, (map, t) => {
    const c = COLOURS[t];
    ramp = LAND_COLOURS[t];
    const before = firstLabel(map);
    map.addSource('land', { type: 'geojson', data });
    map.addLayer({
      id: 'land', type: 'fill', source: 'land',
      paint: {
        'fill-color': colours(),
        'fill-opacity': 0.9,
        'fill-outline-color': t === 'dark' ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.25)',
      },
    }, before);
    addTransitLayers(map, files, c, before);
    apply(map, true);
  });
  const { map } = base;

  map.on('click', 'land', (e) => {
    const p = e.features[0].properties;
    const cat = cats?.[Number(p.cid)];
    if (cat === undefined) return;
    const lines = [[LAND_CATEGORIES[cat], '', 'strong']];
    // Each cell is every patch of land with the same attributes, across the whole city
    const ha = Number(p.area_ha);
    if (ha > 0) lines.push([`Land like this, citywide: ${ha < 1 ? '<1' : fmt(ha)} ha${p.parcels > 0 ? ` · ${plural(p.parcels, 'parcel')}` : ''}`, 'rs-muted']);
    popup?.remove();
    popup = new maplibregl.Popup({ maxWidth: '260px', offset: 8 }).setLngLat(e.lngLat).setDOMContent(popupContent(lines)).addTo(map);
  });
  map.on('mouseenter', 'land', () => (map.getCanvas().style.cursor = 'pointer'));
  map.on('mouseleave', 'land', () => (map.getCanvas().style.cursor = ''));

  return {
    ...base,
    update(next) {
      scenario = next.scenario;
      popup?.remove();
      apply(map);
    },
    destroy() {
      popup?.remove();
      base.destroy();
    },
  };
}
