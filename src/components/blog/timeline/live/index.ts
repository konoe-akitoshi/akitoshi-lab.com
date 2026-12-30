import stylesheet from 'maplibre-gl/dist/maplibre-gl.css?inline';
import type { Leg, Position } from '../data';
import { modes } from '../modes';
import { maplibregl, paletteOf, pixelRatio, styleOf, type Palette } from './paper';
import { placePhotos } from './photos';
import { element, overlap, pointsAlong, type Box, type LiveData } from './shared';
import { focusOf } from '../focus';
import { RESIZED, SHIFTED, stacked, type Screen } from '../screen';

// 動く地図。TimelineMap.astro から、触ろうとしたときに読み込まれる。
// データは /blog/<記事>/timeline.json（src/pages/blog/[slug]/timeline.json.ts）

/** 最初の範囲は、これより寄らない。短い旅でも、まわりの様子が分かるようにする */
const NEAREST = 12;
/** 選んだ移動は、数百mの徒歩でも道が分かるところまで寄る */
const NEAREST_LEG = 15;
/** 外の地図をこの時間（ms）まで待つ */
const PATIENCE = 5000;

/** 地図の端に残す幅。ボタンと出典の実際の大きさと、下から出した並びに隠れる高さから決める */
const paddingOf = (box: HTMLElement, covered: number) => {
  const tools = box.querySelector<HTMLElement>('.tools')!;
  const credit = box.querySelector<HTMLElement>('.credit')!;
  const top = tools.offsetTop + tools.offsetWidth;
  // 地名は点の真ん中から左右へはみ出すので、その分も空ける
  const side = top + tools.offsetTop + tools.offsetWidth / 2;
  return { top, bottom: top + credit.offsetHeight + covered, left: side, right: side };
};

const boundsOf = (legs: Leg[]): maplibregl.LngLatBoundsLike => legs.flatMap(({ path }) => path).reduce((bounds, point) => bounds.extend(point), new maplibregl.LngLatBounds());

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
export async function mount(log: HTMLElement, box: HTMLElement, screen: Screen) {
  // ふつうに import すると、Astro が記事のページの最初から読み込ませるので、ここで足す。
  // ?url だと、ほかのページが同じ CSS をふつうに import したときに、ファイルが書き出されなくなる
  document.head.append(element('style', { textContent: stylesheet }));
  const { legs, photos } = await fetch(log.dataset.timeline!).then((response): Promise<LiveData> => response.json());
  const first = focusOf(legs);
  const animate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const paper = paletteOf(box);
  const style = styleOf(paper);
  const view = { padding: paddingOf(box, screen.covered), maxZoom: NEAREST };
  const canvas = element('div', { className: 'canvas' });
  box.prepend(canvas);

  const map = new maplibregl.Map({
    container: canvas,
    style,
    bounds: boundsOf(first),
    fitBoundsOptions: view,
    pixelRatio: pixelRatio(),
    minZoom: 2.5,
    maxZoom: 17,
    // 記事の中ではページのスクロールを邪魔しない。画面いっぱいに開いている間だけ外す
    cooperativeGestures: true,
    dragRotate: false,
    fadeDuration: 0,
    // 出典は TimelineMap.astro に書いてある
    attributionControl: false,
    locale: {
      'CooperativeGesturesHandler.WindowsHelpText': 'Ctrl を押しながらスクロールで拡大',
      'CooperativeGesturesHandler.MacHelpText': '⌘ を押しながらスクロールで拡大',
    },
  });
  map.touchZoomRotate.disableRotation();
  if (screen.isOpen) map.cooperativeGestures.disable();
  // 外の地図が読めなくても、道筋と写真は出す
  await Promise.race([map.once('load'), new Promise((done) => setTimeout(done, PATIENCE))]);

  drawRoutes(map, legs, paper);
  const inset = first.length < legs.length ? drawInset(map, box, legs, style, paper) : undefined;
  const labels = placeLabels(map, legs, log);
  placePhotos(map, box, legs, photos, labels, screen);

  const fit = (target: Leg[], options: maplibregl.FitBoundsOptions = {}) => map.fitBounds(boundsOf(target), { ...view, padding: paddingOf(box, screen.covered), animate, duration: 900, ...options });
  const moves = [...log.querySelectorAll<HTMLButtonElement>('[data-leg]')];
  const press = (pressed?: HTMLButtonElement) => moves.forEach((move) => move.setAttribute('aria-pressed', String(move === pressed)));
  // 区間を押すとそこへ寄り、もう一度押すと全体に戻る
  for (const move of moves) {
    move.addEventListener('click', () => {
      const back = move.getAttribute('aria-pressed') === 'true';
      // 地図が並びの上にあって見えない幅では、画面いっぱいに開いて見せる
      if (stacked.matches) screen.open(move);
      press(back ? undefined : move);
      if (back) fit(first);
      else fit([legs[Number(move.dataset.leg)]!], { maxZoom: NEAREST_LEG });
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
  box.addEventListener(RESIZED, () => {
    if (screen.isOpen) map.cooperativeGestures.disable();
    else map.cooperativeGestures.enable();
    press();
    map.resize();
    // 全体図の角は、範囲が決まってから選ぶ。写真は地図が止まったときに、それを避けて置き直される
    map.once('move', () => inset?.place());
    fit(first, { animate: false });
  });
  // 並びを上げ下げしても、見ていた所が見える範囲の真ん中に残るようにする
  box.addEventListener(SHIFTED, (event) => map.panBy([0, -(event as CustomEvent<number>).detail], { animate, duration: 300 }));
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
  /** 道筋から離しておく幅（px） */
  const clear = 24;
  /** 道筋に一番重ならない角に置く */
  const place = () => {
    const line = pointsAlong(main, legs);
    const frame = box.getBoundingClientRect();
    const covered = (corner: string) => {
      inset.dataset.corner = corner;
      const { left, top, right, bottom } = inset.getBoundingClientRect();
      return line.filter(([x, y]) => x > left - frame.left - clear && x < right - frame.left + clear && y > top - frame.top - clear && y < bottom - frame.top + clear).length;
    };
    inset.dataset.corner = ['bottom-left', 'top-left', 'bottom-right'].map((corner) => ({ corner, cost: covered(corner) })).reduce((a, b) => (b.cost < a.cost ? b : a)).corner;
  };
  place();
  const map = new maplibregl.Map({ container: canvas, style, bounds: boundsOf(legs), fitBoundsOptions: { padding: 16 }, pixelRatio: pixelRatio(), interactive: false, fadeDuration: 0, attributionControl: false });
  map.once('load', () => {
    drawRoutes(map, legs, paper);
    map.setPaintProperty('flight', 'line-width', 2);
    // 全体の中では点にしかならない区間も、どこなのか分かるようにする
    for (const { mode, path } of legs) if (mode !== 'plane') new maplibregl.Marker({ element: speckOf(mode) }).setLngLat(middleOf(path)).addTo(map);
  });
  return { button: inset, map, place };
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

/** 地名と移動手段の印。重なったら、先に置いたほう（地名）だけを残す。端で切れるものや、別の地点の丸が載る地名も出さない */
function placeLabels(map: maplibregl.Map, legs: Leg[], log: HTMLElement) {
  const labels: HTMLElement[] = [];
  const dots: HTMLElement[] = [];
  const seen = new Set<string>();
  const add = (node: HTMLElement, at: Position, options: maplibregl.MarkerOptions = {}) => new maplibregl.Marker({ element: node, ...options }).setLngLat(at).addTo(map);

  for (const { from, to, path } of legs) {
    const [start, end] = [path[0]!, path.at(-1)!];
    for (const [name, at, other] of [[from, start, end], [to, end, start]] as const) {
      if (seen.has(name)) continue;
      seen.add(name);
      const dot = element('div', { className: 'dot' });
      add(dot, at);
      dots.push(dot);
      // 線の来ない側に書く
      const above = at[1] >= other[1];
      const label = element('div', { className: 'name', textContent: name });
      add(label, at, { anchor: above ? 'bottom' : 'top', offset: [0, above ? -9 : 9] });
      labels.push(label);
    }
  }
  for (const { mode, path } of legs) {
    const badge = element('div', { className: 'badge' }, log.querySelector(`[data-icon="${mode}"]`)!.cloneNode());
    badge.style.setProperty('--mode', modes[mode].color);
    // 地図の印は、置く側が位置を決める
    const marker = element('div', {}, badge);
    add(marker, middleOf(path));
    labels.push(marker);
  }

  const thin = () => {
    const boxOf = (node: HTMLElement): Box => {
      const { left, top, right, bottom } = node.getBoundingClientRect();
      return [left, top, right, bottom];
    };
    const kept: Box[] = [];
    // 端がかすっただけなら読めるので、丸の中心で見る
    const centers = dots.map(boxOf).map(([left, top, right, bottom]) => [(left + right) / 2, (top + bottom) / 2] as const);
    const frame = map.getContainer().getBoundingClientRect();
    for (const label of labels) {
      const box = boxOf(label);
      const hidden = box[0] < frame.left || box[2] > frame.right || kept.some((other) => overlap(box, other) > 0)
        || centers.some(([x, y]) => x > box[0] && x < box[2] && y > box[1] && y < box[3]);
      label.style.visibility = hidden ? 'hidden' : '';
      if (!hidden) kept.push(box);
    }
  };
  map.on('move', thin);
  thin();
  return labels;
}
