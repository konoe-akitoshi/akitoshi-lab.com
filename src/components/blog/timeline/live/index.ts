import * as maplibregl from 'maplibre-gl';
import stylesheet from 'maplibre-gl/dist/maplibre-gl.css?url';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import type { Leg, Position } from '../data';
import { modes } from '../modes';
import { placePhotos } from './photos';
import { element, overlap, pointsAlong, type Box, type LiveData } from './shared';

maplibregl.setWorkerUrl(workerUrl);

// 動く地図。TimelineMap.astro から、触ろうとしたときに読み込まれる。
// データは /blog/<記事>/timeline.json（src/pages/blog/[slug]/timeline.json.ts）

const TILES = 'https://tiles.openfreemap.org/planet';
/** これより寄らない。短い移動でも、まわりの様子が分かるようにする */
const NEAREST = 12;
/** 外の地図をこの時間（ms）まで待つ */
const PATIENCE = 5000;

/** 地図の色。TimelineMap.astro の CSS に書いてあるものを使う */
const paletteOf = (box: HTMLElement) => {
  const css = getComputedStyle(box);
  const color = (name: string) => css.getPropertyValue(`--${name}`).trim();
  return { land: color('land'), wood: color('wood'), sea: color('sea'), coast: color('coast'), road: color('road'), rail: color('rail') };
};
type Palette = ReturnType<typeof paletteOf>;

/** 道筋と写真が主役なので、地図の地名は出さない */
const styleOf = (paper: Palette): maplibregl.StyleSpecification => ({
  version: 8,
  sources: { map: { type: 'vector', url: TILES } },
  layers: [
    { id: 'land', type: 'background', paint: { 'background-color': paper.land } },
    { id: 'wood', type: 'fill', source: 'map', 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'wood'], paint: { 'fill-color': paper.wood } },
    { id: 'river', type: 'line', source: 'map', 'source-layer': 'waterway', paint: { 'line-color': paper.sea } },
    { id: 'water', type: 'fill', source: 'map', 'source-layer': 'water', paint: { 'fill-color': paper.sea } },
    { id: 'coast', type: 'line', source: 'map', 'source-layer': 'water', filter: ['==', ['get', 'class'], 'ocean'], paint: { 'line-color': paper.coast, 'line-width': 0.8 } },
    { id: 'road', type: 'line', source: 'map', 'source-layer': 'transportation', filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service']]], paint: { 'line-color': paper.road, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.6, 12, 3] } },
    { id: 'rail', type: 'line', source: 'map', 'source-layer': 'transportation', filter: ['==', ['get', 'class'], 'rail'], paint: { 'line-color': paper.rail } },
  ],
});

/** 地図の端に残す幅。ボタンと出典の実際の大きさから決める */
const paddingOf = (box: HTMLElement) => {
  const tools = box.querySelector<HTMLElement>('.tools')!;
  const credit = box.querySelector<HTMLElement>('.credit')!;
  const top = tools.offsetTop + tools.offsetWidth;
  const side = top + tools.offsetTop;
  return { top, bottom: top + credit.offsetHeight, left: side, right: side };
};

const boundsOf = (legs: Leg[]): maplibregl.LngLatBoundsLike => legs.flatMap(({ path }) => path).reduce((bounds, point) => bounds.extend(point), new maplibregl.LngLatBounds());
/**
 * 最初に見せる区間。飛行機に合わせると現地の動きが点になるので、飛行機の日は、
 * 飛行機で区切った地上の移動のうち、一番長い時間動いた所に合わせる
 */
function focusOf(legs: Leg[]): Leg[] {
  if (legs.every(({ mode }) => mode !== 'plane')) return legs;
  const groups: Leg[][] = [[]];
  for (const leg of legs) {
    if (leg.mode === 'plane') groups.push([]);
    else groups.at(-1)!.push(leg);
  }
  const moving = (group: Leg[]) => group.reduce((sum, { start, end }) => sum + Date.parse(end) - Date.parse(start), 0);
  const longest = groups.reduce((a, b) => (moving(b) > moving(a) ? b : a));
  return longest.length ? longest : legs;
}

/** 線の長さのちょうど真ん中 */
function middleOf(path: Position[]): Position {
  const reach = [0];
  for (let i = 1; i < path.length; i++) reach.push(reach[i - 1]! + Math.hypot(path[i]![0] - path[i - 1]![0], path[i]![1] - path[i - 1]![1]));
  const half = reach.at(-1)! / 2;
  const i = Math.max(1, reach.findIndex((length) => length >= half));
  const [a, b] = [path[i - 1]!, path[i]!];
  const t = (half - reach[i - 1]!) / (reach[i]! - reach[i - 1]! || 1);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** 地図を動くものに差し替える。片付ける関数を返す */
export async function mount(log: HTMLElement, box: HTMLElement) {
  // ふつうに import すると、Astro が記事のページの最初から読み込ませるので、ここで足す
  const styled = new Promise((done) => document.head.append(element('link', { rel: 'stylesheet', href: stylesheet, onload: done, onerror: done })));
  const [{ legs, photos }] = await Promise.all([fetch(log.dataset.timeline!).then((response): Promise<LiveData> => response.json()), styled]);
  const first = focusOf(legs);
  const animate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const paper = paletteOf(box);
  const style = styleOf(paper);
  const view = { padding: paddingOf(box), maxZoom: NEAREST };
  const canvas = element('div', { className: 'canvas' });
  box.prepend(canvas);

  const map = new maplibregl.Map({
    container: canvas,
    style,
    bounds: boundsOf(first),
    fitBoundsOptions: view,
    minZoom: 2.5,
    maxZoom: 15,
    // ページのスクロールを邪魔しない
    cooperativeGestures: true,
    dragRotate: false,
    fadeDuration: 0,
    // 出典は TimelineMap.astro に書いてある
    attributionControl: false,
    locale: {
      'CooperativeGesturesHandler.WindowsHelpText': 'Ctrl を押しながらスクロールで拡大',
      'CooperativeGesturesHandler.MacHelpText': '⌘ を押しながらスクロールで拡大',
      'CooperativeGesturesHandler.MobileHelpText': '2本の指で動かせます',
    },
  });
  map.touchZoomRotate.disableRotation();
  // 外の地図が読めなくても、道筋と写真は出す
  await Promise.race([map.once('load'), new Promise((done) => setTimeout(done, PATIENCE))]);

  drawRoutes(map, legs, paper);
  const inset = first.length < legs.length ? drawInset(map, box, legs, style, paper) : undefined;
  const labels = placeLabels(map, legs, log);
  placePhotos(map, box, legs, photos, labels);

  const fit = (target: Leg[]) => map.fitBounds(boundsOf(target), { ...view, padding: paddingOf(box), animate, duration: 900 });
  const moves = [...log.querySelectorAll<HTMLButtonElement>('[data-leg]')];
  const press = (pressed?: HTMLButtonElement) => moves.forEach((move) => move.setAttribute('aria-pressed', String(move === pressed)));
  // 区間を押すとそこへ寄り、もう一度押すと全体に戻る
  for (const move of moves) {
    move.addEventListener('click', () => {
      const back = move.getAttribute('aria-pressed') === 'true';
      press(back ? undefined : move);
      fit(back ? first : [legs[Number(move.dataset.leg)]!]);
    });
  }
  for (const button of box.querySelectorAll<HTMLButtonElement>('[data-zoom]')) {
    button.addEventListener('click', () => {
      if (button.dataset.zoom === 'in') map.zoomIn({ animate });
      else if (button.dataset.zoom === 'out') map.zoomOut({ animate });
      else {
        press();
        fit(first);
      }
    });
  }
  inset?.button.addEventListener('click', () => {
    press();
    fit(legs);
  });
  box.querySelector('picture')?.remove();
  map.once('idle', () => (box.dataset.ready = ''));
  return () => {
    inset?.map.remove();
    map.remove();
  };
}

const speckOf = (mode: Leg['mode']) => {
  const speck = element('div', { className: 'speck' });
  speck.style.setProperty('--mode', modes[mode].color);
  return speck;
};

/** 一部の区間に寄って見せるとき、旅の全体を隅に小さく出す。押すと全体に広がる */
function drawInset(main: maplibregl.Map, box: HTMLElement, legs: Leg[], style: maplibregl.StyleSpecification, paper: Palette) {
  const canvas = element('div', { className: 'inset-map' });
  const inset = element('button', { type: 'button', className: 'inset' }, canvas);
  inset.setAttribute('aria-label', '地図を旅の全体に広げる');
  inset.title = '全体を見る';
  box.append(inset);
  // 道筋に一番重ならない角に置く
  const line = pointsAlong(main, legs);
  const frame = box.getBoundingClientRect();
  /** 道筋から離しておく幅（px） */
  const clear = 24;
  const covered = (corner: string) => {
    inset.dataset.corner = corner;
    const { left, top, right, bottom } = inset.getBoundingClientRect();
    return line.filter(([x, y]) => x > left - frame.left - clear && x < right - frame.left + clear && y > top - frame.top - clear && y < bottom - frame.top + clear).length;
  };
  inset.dataset.corner = ['bottom-left', 'top-left', 'bottom-right'].map((corner) => ({ corner, cost: covered(corner) })).reduce((a, b) => (b.cost < a.cost ? b : a)).corner;
  const map = new maplibregl.Map({ container: canvas, style, bounds: boundsOf(legs), fitBoundsOptions: { padding: 16 }, interactive: false, fadeDuration: 0, attributionControl: false });
  map.once('load', () => {
    drawRoutes(map, legs, paper);
    map.setPaintProperty('flight', 'line-width', 2);
    // 全体の中では点にしかならない区間も、どこなのか分かるようにする
    for (const { mode, path } of legs) if (mode !== 'plane') new maplibregl.Marker({ element: speckOf(mode) }).setLngLat(middleOf(path)).addTo(map);
  });
  return { button: inset, map };
}

function drawRoutes(map: maplibregl.Map, legs: Leg[], paper: Palette) {
  map.addSource('route', {
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: legs.map(({ mode, path }) => ({ type: 'Feature', properties: { color: modes[mode].color, plane: mode === 'plane' }, geometry: { type: 'LineString', coordinates: path } })),
    },
  });
  const layout = { 'line-cap': 'round', 'line-join': 'round' } as const;
  map.addLayer({ id: 'halo', type: 'line', source: 'route', filter: ['!', ['get', 'plane']], layout, paint: { 'line-color': paper.land, 'line-width': 8 } });
  map.addLayer({ id: 'flight', type: 'line', source: 'route', filter: ['get', 'plane'], layout, paint: { 'line-color': ['get', 'color'], 'line-width': 2.75, 'line-dasharray': [1, 1.8] } });
  map.addLayer({ id: 'route', type: 'line', source: 'route', filter: ['!', ['get', 'plane']], layout, paint: { 'line-color': ['get', 'color'], 'line-width': 5 } });
}

/** 地名と移動手段の印。重なったら、先に置いたほう（地名）だけを残す。端で切れるものも出さない */
function placeLabels(map: maplibregl.Map, legs: Leg[], log: HTMLElement) {
  const labels: HTMLElement[] = [];
  const seen = new Set<string>();
  const add = (node: HTMLElement, at: Position, options: maplibregl.MarkerOptions = {}) => new maplibregl.Marker({ element: node, ...options }).setLngLat(at).addTo(map);

  for (const { from, to, path } of legs) {
    const [start, end] = [path[0]!, path.at(-1)!];
    for (const [name, at, other] of [[from, start, end], [to, end, start]] as const) {
      if (seen.has(name)) continue;
      seen.add(name);
      add(element('div', { className: 'dot' }), at);
      // 線の来ない側に書く
      const above = at[1] >= other[1];
      const label = element('div', { className: 'name', textContent: name });
      add(label, at, { anchor: above ? 'bottom' : 'top', offset: [0, above ? -9 : 9] });
      labels.push(label);
    }
  }
  for (const { mode, path } of legs) {
    const badge = log.querySelector<HTMLElement>(`[data-badge="${mode}"]`)!.cloneNode(true) as HTMLElement;
    badge.style.setProperty('--mode', modes[mode].color);
    // 地図の印は、置く側が位置を決める
    const marker = element('div', {}, badge);
    add(marker, middleOf(path));
    labels.push(marker);
  }

  const thin = () => {
    const kept: Box[] = [];
    const frame = map.getContainer().getBoundingClientRect();
    for (const label of labels) {
      const { left, top, right, bottom } = label.getBoundingClientRect();
      const hidden = left < frame.left || right > frame.right || kept.some((other) => overlap([left, top, right, bottom], other) > 0);
      label.style.visibility = hidden ? 'hidden' : '';
      if (!hidden) kept.push([left, top, right, bottom]);
    }
  };
  map.on('move', thin);
  thin();
  return labels;
}
