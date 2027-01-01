// 補正を試すページの地図。記録のままの線が、実際に通った道へ動く
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Basis, Mode, Part, Position } from '../../../scripts/trip-log';
import { maplibregl, paletteOf, styleOf } from '../blog/timeline/live/paper';
import { modes } from '../blog/timeline/modes';
import type { Day } from './worker';

export interface Line {
  mode: Mode;
  /** 記録のまま。補正で足された区間にはない */
  raw?: Position[];
  /** 補正した線。まだの区間にはない */
  fixed?: Part[];
  from?: string;
  to?: string;
}

const joined = (parts: Part[]) => parts.flatMap(({ path }, i) => (i ? path.slice(1) : path));

/** 線を動かすときの点の数と、かける時間（ms） */
const POINTS = 160;
const MOVE = 900;

const empty: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const line = (path: Position[], properties = {}) => ({ type: 'Feature' as const, properties, geometry: { type: 'LineString' as const, coordinates: path } });
const boundsOf = (paths: Position[][]) => paths.flat().reduce((bounds, p) => bounds.extend(p), new maplibregl.LngLatBounds());

/** 線を、長さで等分した点にする。2本の線の間を動かすため */
function even(path: Position[]): Position[] {
  const along = [0];
  for (let i = 1; i < path.length; i++) along.push(along[i - 1]! + Math.hypot(path[i]![0] - path[i - 1]![0], path[i]![1] - path[i - 1]![1]));
  let i = 1;
  return Array.from({ length: POINTS + 1 }, (_, n) => {
    const target = (along.at(-1)! * n) / POINTS;
    while (i < path.length - 1 && along[i]! < target) i++;
    const [a, b] = [path[i - 1]!, path[i]!];
    const t = (target - along[i - 1]!) / (along[i]! - along[i - 1]! || 1);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  });
}
const ease = (t: number) => 1 - (1 - t) ** 3;

export function openMap(container: HTMLElement, onPick: (date: string) => void) {
  const paper = paletteOf(container);
  const computed = getComputedStyle(container);
  const ink = computed.getPropertyValue('--ink').trim();
  const style = styleOf(paper);
  const map = new maplibregl.Map({
    container,
    style: {
      ...style,
      glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
      layers: [
        ...style.layers,
        ...(['city', 'town'] as const).map((kind): maplibregl.SymbolLayerSpecification => ({
          id: kind, type: 'symbol', source: 'map', 'source-layer': 'place', minzoom: kind === 'city' ? 5 : 9, filter: ['==', ['get', 'class'], kind],
          layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 12 },
          paint: { 'text-color': paper.coast, 'text-halo-color': paper.land, 'text-halo-width': 1.5 },
        })),
      ],
    },
    center: [138, 38],
    zoom: 4,
    maxZoom: 17,
    dragRotate: false,
    attributionControl: { compact: true },
    localIdeographFontFamily: computed.fontFamily,
  });
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }));
  const still = matchMedia('(prefers-reduced-motion: reduce)');

  let lines: (Line & { shift?: [Position[], Position[]]; t: number })[] = [];
  let corrected = true;
  let running = 0;

  const source = (id: string) => map.getSource<maplibregl.GeoJSONSource>(id);
  const ready = new Promise<void>((done) => map.once('style.load', () => {
    for (const id of ['days', 'now', 'places']) map.addSource(id, { type: 'geojson', data: empty });
    const layout = { 'line-cap': 'round', 'line-join': 'round' } as const;
    map.addLayer({ id: 'days', type: 'line', source: 'days', layout, paint: { 'line-color': ink, 'line-opacity': ['case', ['get', 'air'], 0.25, 0.6], 'line-width': ['case', ['get', 'air'], 1, 1.75] } });
    // 細い線でも押せるように、見えない太い線で受ける
    map.addLayer({ id: 'days-hit', type: 'line', source: 'days', paint: { 'line-opacity': 0, 'line-width': 16 } });
    // 確かさは、線の切れ方で見せる。見本は TripLog.svelte の .key
    const sure = (basis: Basis): maplibregl.ExpressionSpecification => ['==', ['get', 'basis'], basis];
    map.addLayer({ id: 'unknown', type: 'line', source: 'now', filter: sure('unknown'), layout, paint: { 'line-color': ['get', 'color'], 'line-width': 2.5, 'line-dasharray': [0, 3] } });
    map.addLayer({ id: 'guess', type: 'line', source: 'now', filter: sure('guess'), layout: { 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 3, 'line-dasharray': [2.5, 1.5] } });
    map.addLayer({ id: 'halo', type: 'line', source: 'now', filter: sure('record'), layout, paint: { 'line-color': paper.land, 'line-width': 8 } });
    map.addLayer({ id: 'now', type: 'line', source: 'now', filter: sure('record'), layout, paint: { 'line-color': ['get', 'color'], 'line-width': 4.5 } });
    map.addLayer({ id: 'dots', type: 'circle', source: 'places', paint: { 'circle-radius': 4.5, 'circle-color': '#fff', 'circle-stroke-color': ink, 'circle-stroke-width': 2.5 } });
    map.addLayer({ id: 'names', type: 'symbol', source: 'places', layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': 13, 'text-variable-anchor': ['bottom', 'top', 'left', 'right'], 'text-radial-offset': 0.7 }, paint: { 'text-color': ink, 'text-halo-color': paper.land, 'text-halo-width': 2 } });
    map.on('click', 'days-hit', ({ features }) => onPick(features![0]!.properties.date));
    map.on('mousemove', 'days-hit', () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', 'days-hit', () => (map.getCanvas().style.cursor = ''));
    done();
  }));

  const draw = () => {
    source('now')?.setData({
      type: 'FeatureCollection',
      features: lines.flatMap(({ mode, raw, fixed, shift, t }) => {
        const color = modes[mode].color;
        if (t === 1 && fixed) return fixed.map(({ basis, path }) => line(path, { color, basis }));
        const path = t === 0 ? raw : shift?.[0].map((a, i): Position => { const b = shift[1][i]!; const k = ease(t); return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]; });
        return path ? [line(path, { color, basis: 'record' })] : [];
      }),
    });
  };
  /** 線を、今見せたい側へ動かす */
  const run = () => {
    cancelAnimationFrame(running);
    let last = performance.now();
    const step = (now: number) => {
      const by = still.matches ? 1 : (now - last) / MOVE;
      last = now;
      let moving = false;
      for (const item of lines) {
        const goal = corrected && item.fixed ? 1 : 0;
        if (item.t === goal) continue;
        item.t = item.shift ? (goal ? Math.min(1, item.t + by) : Math.max(0, item.t - by)) : goal;
        moving ||= item.t !== goal;
      }
      draw();
      if (moving) running = requestAnimationFrame(step);
    };
    running = requestAnimationFrame(step);
  };
  const showPlaces = () => {
    const places = new Map<string, Position>();
    if (corrected) for (const { from, to, fixed } of lines) if (fixed) for (const [name, at] of [[from, fixed[0]!.path[0]!], [to, fixed.at(-1)!.path.at(-1)!]] as const) if (name && name !== '？' && !places.has(name)) places.set(name, at);
    source('places')?.setData({ type: 'FeatureCollection', features: [...places].map(([name, coordinates]) => ({ type: 'Feature', properties: { name }, geometry: { type: 'Point', coordinates } })) });
  };
  const fit = (paths: Position[][], maxZoom = 15) => {
    const { clientWidth, clientHeight } = container;
    if (paths.length) map.fitBounds(boundsOf(paths), { padding: Math.min(64, clientWidth / 8, clientHeight / 8), maxZoom, duration: still.matches ? 0 : 700 });
  };

  return {
    /** 全部の日 */
    async showDays(days: Day[], move = true) {
      await ready;
      lines = [];
      draw();
      showPlaces();
      source('days')!.setData({ type: 'FeatureCollection', features: days.flatMap(({ date, legs }) => legs.map(({ path, mode }) => line(path, { date, air: mode === 'plane' }))) });
      // 何年分もあると、重なって塗りつぶれる
      map.setPaintProperty('days', 'line-opacity', ['case', ['get', 'air'], 0.25, days.length > 100 ? 0.3 : 0.6]);
      if (move) fit(days.flatMap(({ legs }) => legs.map(({ path }) => path)));
    },
    /** 選んだ日の、記録のままの線 */
    async showRaw(raw: Line[]) {
      await ready;
      source('days')!.setData(empty);
      lines = raw.map((item) => ({ ...item, t: 0 }));
      corrected = true;
      draw();
      showPlaces();
      fit(raw.flatMap(({ raw }) => (raw ? [raw] : [])));
    },
    /** 補正できた区間を入れる */
    async place(index: number | undefined, item: Line) {
      await ready;
      const old = index === undefined ? undefined : lines[index];
      const next = { ...old, ...item, t: old?.t ?? 0, shift: old?.raw && item.fixed && ([even(old.raw), even(joined(item.fixed))] as [Position[], Position[]]) };
      if (index === undefined) lines.push(next);
      else lines[index] = next;
      run();
      showPlaces();
    },
    /** 記録のままと、補正した後を切り替える */
    turn(after: boolean) {
      corrected = after;
      run();
      showPlaces();
    },
    focus: (path: Position[]) => fit([path], 16),
    fit: (paths: Position[][]) => fit(paths),
    remove() {
      cancelAnimationFrame(running);
      map.remove();
    },
  };
}
