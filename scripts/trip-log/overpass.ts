// OpenStreetMap を条件で検索できるサーバー（Overpass）を、地図として使う。手元で少しずつ作るとき用。
// 無料の借り物で大勢では使えないので、画面から使うときは tiles.ts にする。取ってきたものは cache のフォルダに残す
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { AREAS, LANES_RADIUS, NEARBY, PREMISES_RADIUS, ROADS, RUNWAYS, TERMINAL_RADIUS, type Atlas, type Spot, type Way } from './atlas';
import { findFlight, findUsual } from './flight';
import { distance, type Mode, type Position } from './geo';

/** 乗り場の条件 */
const TERMINALS: Partial<Record<Mode, string>> = {
  plane: 'nwr[aeroway=aerodrome][name]',
  ship: 'nwr[amenity=ferry_terminal][name]',
  train: 'node[railway~"^(station|halt)$"][name]',
  bus: 'node[highway=bus_stop][name]',
};
const SPOTS = ['amenity', 'shop', 'tourism', 'leisure', 'historic', 'railway', 'aeroway', 'man_made', 'natural'].map((key) => `nwr[${key}][name]`);
const roads = (names: string) => `way[highway~"^(${names})$"]`;

const runwaysIn = (cache: string): Atlas['runways'] => ([lng, lat]) => overpass(`[out:json][timeout:60];way[aeroway=runway][ref](around:${RUNWAYS},${lat.toFixed(2)},${lng.toFixed(2)});out body geom;`, cache);

/** homes からこれより近い位置は、丸めてから頼む（km） */
const PRIVATE = 0.5;
/** 丸めるマス目の大きさ（度）。約2km で、tiles.ts の一番細かいタイルと同じくらい */
const ROUGH = 0.02;

/** cache は、取ってきたものを残すフォルダ。homes（自宅）のまわりは、どのマス目かだけを伝え、そのぶん広く取る */
export const overpassAtlas = (cache: string, homes: Position[] = []): Atlas => {
  /** 点のまわり（m）を探す条件 */
  const around = (p: Position, radius: number) => {
    if (!homes.some((home) => distance(home, p) < PRIVATE)) return `(around:${radius},${p[1]},${p[0]});`;
    const centre = p.map((n) => (Math.floor(n / ROUGH) + 0.5) * ROUGH) as Position;
    const corner = distance(centre, [centre[0] + ROUGH / 2, centre[1] + ROUGH / 2]) * 1000;
    return `(around:${Math.ceil(radius + corner)},${centre[1].toFixed(2)},${centre[0].toFixed(2)});`;
  };
  return {
    ways(mode, via) {
      const [lngs, lats] = [via.map((p) => p[0]), via.map((p) => p[1])];
      const margin = 0.03;
      const box = [Math.min(...lats) - margin, Math.min(...lngs) - margin, Math.max(...lats) + margin, Math.max(...lngs) + margin].map((n) => n.toFixed(2));
      const lines = mode === 'train' ? 'way[railway~"^(rail|subway|light_rail|tram|narrow_gauge)$"]' : mode === 'ship' ? 'way[route=ferry]' : roads(ROADS[mode]!);
      const lanes = mode === 'car' || mode === 'taxi' || mode === 'bus' ? [...new Set(via.map((p) => roads('unclassified|residential') + around(p, LANES_RADIUS)))] : [];
      const premises = mode === 'train' || mode === 'ship' ? [] : [via[0]!, via.at(-1)!].map((p) => `${roads('service|footway|pedestrian')}[access!=private]${around(p, PREMISES_RADIUS)}`);
      return overpass(`[out:json][timeout:60];(${lines}(${box});${[...premises, ...lanes].join('')});out body geom;`, cache);
    },
    spots(stops) {
      const parts = stops.flatMap(({ at, modes }) => [
        ...Object.entries(TERMINALS).filter(([mode]) => modes.includes(mode as Mode)).map(([mode, filter]) => filter + around(at, TERMINAL_RADIUS[mode as Mode]!)),
        ...SPOTS.map((filter) => filter + around(at, NEARBY)),
      ]);
      return overpass<Spot>(`[out:json][timeout:60];(${[...new Set(parts)].join('')});out body bb qt;`, cache);
    },
    areas(points) {
      const parts = new Set(points.map(([lng, lat]) => `node[place~"^(${Object.keys(AREAS).join('|')})$"][name](around:5000,${lat.toFixed(2)},${lng.toFixed(2)});`));
      return overpass<Spot>(`[out:json][timeout:60];(${[...parts].join('')});out body;`, cache);
    },
    stations(home) {
      // 約20km 四方
      const [west, south] = home.map((n) => Math.floor(n * 10) / 10) as Position;
      return overpass<Spot>(`[out:json][timeout:60];node[railway=station][name](${(south - 0.05).toFixed(2)},${(west - 0.05).toFixed(2)},${(south + 0.15).toFixed(2)},${(west + 0.15).toFixed(2)});out body;`, cache);
    },
    coast(points, radius) {
      const spots = new Set(points.map((p) => `way[natural=coastline](around:${radius * 1000},${p[1].toFixed(2)},${p[0].toFixed(2)});`));
      return overpass(`[out:json][timeout:60];(${[...spots].join('')});out geom;`, cache);
    },
    runways: runwaysIn(cache),
    flights: { find: (at) => findFlight({ ...at, cache, runways: runwaysIn(cache) }), usual: (at) => findUsual({ ...at, cache, runways: runwaysIn(cache) }) },
  };
};

const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];

/** 無料で借りているサーバーなので、一度に1つだけ頼む */
let queue: Promise<unknown> = Promise.resolve();
const wait = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));

/** 同じ問い合わせは、手元に残したものを使う */
export async function overpass<T = Way>(query: string, cache: string): Promise<T[]> {
  const file = `${cache}/${createHash('sha1').update(query).digest('hex')}.json`;
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')).elements;
  const asked = queue.then(() => ask(query));
  queue = asked.catch(() => undefined);
  const text = await asked;
  mkdirSync(cache, { recursive: true });
  writeFileSync(file, text);
  return JSON.parse(text).elements;
}

async function ask(query: string): Promise<string> {
  // 混んでいると断られるので、だんだん長く間をあけて頼む
  for (const pause of [0, 5, 15, 30]) {
    await wait(pause);
    for (const server of SERVERS) {
      const text = await fetch(server, {
        method: 'POST',
        headers: { 'User-Agent': 'trip-log/1.0', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(75_000),
      }).then((response) => (response.ok ? response.text() : undefined)).catch(() => undefined);
      // 途中で打ち切られた答えは、成功の形で「remark」を付けて返ってくる
      if (text && !/"remark":\s*"runtime error/.test(text)) return text;
    }
  }
  throw new Error('OpenStreetMap のデータを取得できませんでした。少し待ってやり直してください（取れた分は残っているので、続きから始まります）');
}
