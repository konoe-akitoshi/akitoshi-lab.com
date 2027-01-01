// 地図の絵を描くためのタイル（OpenFreeMap、OpenMapTiles の形）を、地図として使う。ブラウザでも動く。
//
// 固定のファイルを配るだけの仕組みなので、大勢で使っても詰まりにくく、混んでいても断られない。外へ伝わるのも、
// 立ち寄った点ではなく、どの四角（一番細かくて約2km 四方）を見たかだけになる。
// 絵のためのデータなので、道のつながりは入っていない。端が触れている所と、同じ高さで交わる所をつなぐ。
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { AREAS, LANES, LANES_RADIUS, NEARBY, PREMISES, PREMISES_RADIUS, ROADS, RUNWAYS, TERMINAL_RADIUS, type Atlas, type Spot, type Way } from './atlas';
import { distance, type Mode, type Position } from './geo';
import { Grid, type Box, type Point } from './grid';

const SOURCE = 'https://tiles.openfreemap.org/planet';
/** 一番細かいタイル。店や細い道は、ここにしかない */
const FINEST = 14;
/** 駅からこの距離（km）までの線路を、その駅のものとみなす */
const AT_PLATFORM = 0.1;
/** 道が入っている、一番粗いタイル */
const COARSEST = 6;
/** 1区間の道に使うタイルの数。長い移動ほど、粗いタイルにする */
const ENOUGH = 60;
/** 一度に頼む数 */
const TOGETHER = 12;
/** タイル1枚の目盛りの数 */
const EXTENT = 4096;
/** この目盛りより近ければ、道の端がつながっているとみなす */
const TOUCH = 4;
/** 粗いタイルでは、短い橋や地下の部分が省かれる。行き止まりの端どうしがこれより近ければ、省かれたとみなしてつなぐ（km） */
const DROPPED = 0.3;
/** 道のつなぎ目を探すマス目の大きさ（タイルの目盛り）。一番細かいタイルで、約40m になる */
const CELL = EXTENT / 64;
const KM = 111.2;

interface Tile {
  x: number;
  y: number;
  z: number;
}
type Bounds = [west: number, south: number, east: number, north: number];
interface Feature {
  tags: Record<string, string | number | boolean>;
  /** 世界を1枚にした目盛りの上の線 */
  lines: Point[][];
}

const world = (z: number) => 2 ** z * EXTENT;
const project = ([lng, lat]: Position, z: number): Point => {
  const size = world(z);
  return [((lng + 180) / 360) * size, ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * size];
};
const unproject = ([x, y]: Point, z: number): Position => {
  const size = world(z);
  return [(x / size) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / size))) * 180) / Math.PI];
};
/** 四角の中のタイル */
function* tilesIn([west, south, east, north]: Bounds, z: number): Generator<Tile> {
  const [[left, top], [right, bottom]] = [project([west, north], z), project([east, south], z)];
  for (let x = Math.floor(left / EXTENT); x <= Math.floor(right / EXTENT); x++) for (let y = Math.floor(top / EXTENT); y <= Math.floor(bottom / EXTENT); y++) yield { x: (x + 2 ** z) % 2 ** z, y, z };
}
/** 点から線分までの目盛りの数 */
const fromSegment = (p: Point, a: Point, b: Point) => {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.sqrt((a[0] + t * dx - p[0]) ** 2 + (a[1] + t * dy - p[1]) ** 2);
};
/** 点から km までの四角 */
const around = ([lng, lat]: Position, km: number): Bounds => {
  const [up, right] = [km / KM, km / KM / Math.cos((lat * Math.PI) / 180)];
  return [lng - right, lat - up, lng + right, lat + up];
};
const unique = (tiles: Iterable<Tile>) => [...new Map([...tiles].map((tile) => [`${tile.z}/${tile.x}/${tile.y}`, tile])).values()];

/** via に沿った帯を、四角の並びで返す。点の間が長いほど、どこを通ったか分からないので幅を広げる */
function along(via: Position[], mode: Mode, subway: boolean): Bounds[] {
  // 線路は駅の間で大きく曲がり、航路は沖へ大きくふくらむ
  const [least, most] = (mode === 'train' && !subway) || mode === 'ship' ? [2, 120] : [0.5, 30];
  // 山を避ける線路は、直線の3分の1ほどまで横へふくらむ（金沢と長野の間など）
  const swell = mode === 'train' && !subway ? 0.35 : 0.2;
  const boxes: Bounds[] = [];
  for (let i = 1; i < via.length; i++) {
    const [a, b] = [via[i - 1]!, via[i]!];
    const length = distance(a, b);
    const width = Math.min(least + length * swell, most);
    const steps = Math.max(1, Math.ceil(length / width));
    for (let step = 0; step <= steps; step++) boxes.push(around([a[0] + ((b[0] - a[0]) * step) / steps, a[1] + ((b[1] - a[1]) * step) / steps], width));
  }
  return boxes;
}

/** 1区間に使うタイル。多すぎれば、粗くする */
function coverOf(mode: Mode, via: Position[], subway = false) {
  const boxes = along(via, mode, subway);
  for (let z = FINEST; ; z--) {
    const tiles = unique(boxes.flatMap((box) => [...tilesIn(box, z)]));
    if (tiles.length <= (subway ? ENOUGH * 2 : ENOUGH) || z === COARSEST) return { z, tiles, boxes };
  }
}

/** 線を、タイルの中の部分だけにする。タイルは隣と少し重なっているので、そのままつなぐと二重になる */
function clip(line: Point[]): Point[][] {
  const parts: Point[][] = [];
  let part: Point[] = [];
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1]!, line[i]!];
    let [enter, leave] = [0, 1];
    for (const axis of [0, 1] as const) {
      const by = b[axis] - a[axis];
      if (by === 0) {
        if (a[axis] < 0 || a[axis] > EXTENT) enter = 2;
        continue;
      }
      const [near, far] = [-a[axis] / by, (EXTENT - a[axis]) / by].sort((p, q) => p - q) as [number, number];
      [enter, leave] = [Math.max(enter, near), Math.min(leave, far)];
    }
    if (enter >= leave) continue;
    const at = (t: number): Point => (t === 0 ? a : t === 1 ? b : [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t)]);
    if (enter > 0 || part.length === 0) {
      if (part.length > 1) parts.push(part);
      part = [at(enter)];
    }
    part.push(at(leave));
  }
  if (part.length > 1) parts.push(part);
  return parts;
}

/** 線が、どれかの点から km までを通るか */
function beside(centres: Position[], km: number, z: number) {
  const reach = Math.max(...centres.map(([, lat]) => (km / KM / 360 / Math.cos((lat * Math.PI) / 180)) * world(z)));
  const grid = new Grid<Point>(reach * 2);
  for (const p of centres.map((centre) => project(centre, z))) grid.add([p, p], p);
  return (line: Point[]) => line.some((b, i) => {
    const a = line[i - 1] ?? b;
    const box: Box = [[Math.min(a[0], b[0]) - reach, Math.min(a[1], b[1]) - reach], [Math.max(a[0], b[0]) + reach, Math.max(a[1], b[1]) + reach]];
    return [...grid.within(box)].some((p) => fromSegment(p, a, b) < reach);
  });
}

/** 線の集まりを、番号の付いた点でつながる道にする。crossing なら、同じ高さで交わる所もつなぐ */
function connect(lines: { points: Point[]; tags: Record<string, string>; level: string }[], z: number, crossing: boolean): Way[] {
  const numbers = new Map<number, number>();
  const numberOf = (p: Point) => {
    const key = p[0] * 2 ** 27 + p[1];
    return numbers.get(key) ?? numbers.set(key, numbers.size + 1).get(key)!;
  };
  interface Segment {
    line: number;
    a: Point;
    b: Point;
    level: string;
    /** 途中で別の道とつながる所 */
    joints: { t: number; at: Point }[];
  }
  const grid = new Grid<Segment>(CELL);
  const segments = lines.map(({ points, level }, line) => points.slice(1).map((b, i) => {
    const segment: Segment = { line, a: points[i]!, b, level, joints: [] };
    grid.add([segment.a, b], segment);
    return segment;
  }));
  /** 何本の線の端があるか */
  const met = new Map<number, number>();
  const ends = lines.flatMap(({ points, level }, line) => [points[0]!, points.at(-1)!].map((end) => ({ line, level, end })));
  for (const { end } of ends) met.set(numberOf(end), (met.get(numberOf(end)) ?? 0) + 1);
  const loose: typeof ends = [];
  for (const { line, level, end } of ends) {
    let joined = met.get(numberOf(end))! > 1;
    for (const segment of grid.near(end, TOUCH)) {
      if (segment.line === line) continue;
      const { a, b } = segment;
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const t = Math.max(0, Math.min(1, ((end[0] - a[0]) * dx + (end[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(a[0] + t * dx - end[0], a[1] + t * dy - end[1]) > TOUCH) continue;
      // 端どうしでなければ、同じ高さのときだけ。地下の線路の端が、真上を通る線路につながってしまう
      if (level === segment.level || [a, b].some((p) => Math.hypot(p[0] - end[0], p[1] - end[1]) <= TOUCH)) {
        segment.joints.push({ t, at: end });
        joined = true;
      }
    }
    if (!joined) loose.push({ line, level, end });
  }
  if (crossing) {
    for (const [p, q] of grid.pairs()) {
      if (p.line === q.line || p.level !== q.level) continue;
      const [px, py, qx, qy] = [p.b[0] - p.a[0], p.b[1] - p.a[1], q.b[0] - q.a[0], q.b[1] - q.a[1]];
      const cross = px * qy - py * qx;
      if (cross === 0) continue;
      const [ox, oy] = [q.a[0] - p.a[0], q.a[1] - p.a[1]];
      const [t, u] = [(ox * qy - oy * qx) / cross, (ox * py - oy * px) / cross];
      if (t < 0 || t > 1 || u < 0 || u > 1) continue;
      const at: Point = [Math.round(p.a[0] + px * t), Math.round(p.a[1] + py * t)];
      p.joints.push({ t, at });
      q.joints.push({ t: u, at });
    }
  }
  const reach = (DROPPED * world(z)) / (2 * Math.PI * 6371 * Math.cos(Math.atan(Math.sinh(Math.PI * (1 - (2 * (lines[0]?.points[0]![1] ?? 0)) / world(z))))));
  const gaps = new Grid<(typeof ends)[number]>(reach);
  for (const item of loose) gaps.add([item.end, item.end], item);
  const wayOf = (points: Point[], tags: Record<string, string>): Way => ({ nodes: points.map(numberOf), geometry: points.map((p) => { const [lon, lat] = unproject(p, z); return { lon, lat }; }), tags });
  const bridges = z === FINEST ? [] : loose.flatMap(({ line, end }) => {
    const [next] = [...gaps.near(end, reach)].filter((other) => other.line !== line).map((other) => ({ ...other, far: Math.hypot(other.end[0] - end[0], other.end[1] - end[1]) })).filter(({ far }) => far <= reach).sort((a, b) => a.far - b.far);
    return next ? [wayOf([end, next.end], { ...lines[line]!.tags, oneway: 'no' })] : [];
  });
  return [...bridges, ...segments.map((parts, line) => {
    const points = [parts[0]!.a, ...parts.flatMap(({ b, joints }) => [...joints.sort((p, q) => p.t - q.t).map(({ at }) => at), b])];
    return wayOf(points, lines[line]!.tags);
  })];
}

const isRail = ({ class: kind }: Feature['tags']) => kind === 'rail' || kind === 'transit';
/** 地図の絵の道の種類を、OpenStreetMap の highway の値に直す */
function highwayOf({ class: kind, subclass, ramp }: Feature['tags']): string {
  if (kind === 'minor') return 'residential';
  if (kind === 'path') return String(subclass ?? 'path');
  return ramp ? `${kind}_link` : String(kind);
}

/** 場所として使わないもの（柵、看板、事務所など） */
const NOISE = /^(bollard|gate|lift_gate|cycle_barrier|stile|sally_port|toll_booth|entrance|information|office|basin|parking|motorcycle_parking|bicycle_parking|toilets|waste_basket|recycling|drinking_water)$/;
/** 地図の絵の場所の種類を、OpenStreetMap のタグに直す */
function placeOf({ class: kind, subclass = '', name }: Feature['tags']): Record<string, string> | undefined {
  if (!name || NOISE.test(String(kind)) || NOISE.test(String(subclass))) return undefined;
  const tags = { name: String(name) };
  if (subclass === 'bus_stop') return { ...tags, highway: 'bus_stop' };
  if (subclass === 'tram_stop' || subclass === 'subway_entrance') return { ...tags, railway: String(subclass) };
  if (kind === 'railway') return { ...tags, railway: subclass === 'halt' ? 'halt' : 'station' };
  return { ...tags, amenity: String(subclass || kind) };
}

/** 地図タイルを使う地図。一度取ったタイルは、同じ画面の間は使い回す */
export function tileAtlas(): Atlas {
  let address: Promise<string> | undefined;
  const kept = new Map<string, Promise<VectorTile | undefined>>();
  const waiting: (() => void)[] = [];
  let running = 0;
  const take = async <T>(work: () => Promise<T>): Promise<T> => {
    if (running >= TOGETHER) await new Promise<void>((done) => waiting.push(done));
    else running++;
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
  const get = async (url: string) => {
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) }).catch(() => undefined);
      if (response?.ok || response?.status === 404 || response?.status === 204) return response;
      if (attempt === 2) throw new Error('地図のデータを取得できませんでした。通信を確かめて、もう一度試してください');
      await new Promise((done) => setTimeout(done, 1000 * (attempt + 1)));
    }
  };
  const load = ({ x, y, z }: Tile) => {
    const key = `${z}/${x}/${y}`;
    const tile = kept.get(key) ?? take(async () => {
      address ??= get(SOURCE).then((response) => response.json()).then(({ tiles }) => tiles[0]);
      const response = await get((await address).replace('{z}/{x}/{y}', key));
      const bytes = response.ok ? await response.arrayBuffer() : undefined;
      return bytes?.byteLength ? new VectorTile(new PbfReader(bytes)) : undefined;
    });
    kept.set(key, tile);
    // 失敗したものを残すと、やり直しても取れない
    tile.catch(() => {
      kept.delete(key);
      address = undefined;
    });
    return tile;
  };
  const read = async (tiles: Tile[], layer: string, wanted: (tags: Feature['tags']) => boolean, whole = false): Promise<Feature[]> => {
    const found = await Promise.all(tiles.map(async (tile): Promise<Feature[]> => {
      const data = (await load(tile))?.layers[layer];
      if (!data) return [];
      return Array.from({ length: data.length }, (_, i) => data.feature(i)).filter(({ properties }) => wanted(properties)).map((feature) => {
        const scale = EXTENT / feature.extent;
        const lines = feature.loadGeometry().map((line) => line.map(({ x, y }): Point => [Math.round(x * scale), Math.round(y * scale)]));
        return { tags: feature.properties, lines: (whole ? lines : lines.flatMap(clip)).map((line) => line.map(([x, y]): Point => [x + tile.x * EXTENT, y + tile.y * EXTENT])) };
      });
    }));
    return found.flat();
  };

  const runways: Atlas['runways'] = async (airport) => {
    const z = 12;
    const found = await read([...tilesIn(around(airport, RUNWAYS / 1000), z)], 'aeroway', ({ class: kind, ref }) => kind === 'runway' && !!ref);
    return found.flatMap(({ tags, lines }) => lines.map((points) => ({ nodes: [], tags: { ref: String(tags.ref) }, geometry: points.map((p) => { const [lon, lat] = unproject(p, z); return { lon, lat }; }) })));
  };

  /** 地下鉄や空港の鉄道は、一番細かいタイルにしか載っていない。粗いタイルでは線路のない所に点があれば、範囲を絞って細かいタイルで読む */
  const coverFor = async (mode: Mode, via: Position[]) => {
    const cover = coverOf(mode, via);
    if (mode !== 'train' || cover.z === FINEST) return cover;
    const fine = coverOf(mode, via, true);
    if (fine.z !== FINEST) return cover;
    /** そばに線路のある点の数 */
    const served = async (tiles: Tile[], z: number) => {
      const lines = (await read(tiles, 'transportation', isRail)).flatMap(({ lines }) => lines);
      return via.filter((p) => lines.some(beside([p], AT_PLATFORM, z))).length;
    };
    const rough = await served(cover.tiles, cover.z);
    return rough < via.length && (await served(unique(via.flatMap((p) => [...tilesIn(around(p, AT_PLATFORM), FINEST)])), FINEST)) > rough ? fine : cover;
  };

  return {
    runways,
    prepare(mode, via) {
      // 取れなければ、使うときにもう一度試す
      coverFor(mode, via).then(({ tiles }) => { for (const tile of tiles) load(tile).catch(() => {}); }).catch(() => {});
    },

    async ways(mode, via) {
      const { z, tiles, boxes } = await coverFor(mode, via);
      // タイルは帯よりずっと広いことがあるので、帯にかからない道は落とす
      const corners = ([west, south, east, north]: Bounds): Box => [project([west, north], z), project([east, south], z)];
      const band = new Grid<Bounds>(EXTENT);
      for (const box of boxes) band.add(corners(box), box);
      const inBand = ({ points }: { points: Point[] }) => {
        const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
        return band.touches([[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]]);
      };
      const lineOf = (tags: Record<string, string>) => ({ lines, tags: feature }: Feature) => lines.map((points) => ({ points, tags: { ...tags, ...(mode === 'train' ? {} : { highway: highwayOf(feature), oneway: feature.oneway ? 'yes' : 'no' }) }, level: `${feature.brunnel ?? ''}${feature.layer ?? ''}`, reversed: feature.oneway === -1 }));
      if (mode === 'train') return connect((await read(tiles, 'transportation', isRail)).flatMap((feature) => lineOf(feature.tags.service ? { service: String(feature.tags.service) } : {})(feature)).filter(inBand), z, false);
      if (mode === 'ship') return connect((await read(tiles, 'transportation', ({ class: kind }) => kind === 'ferry')).flatMap(lineOf({})).filter(inBand), z, false);
      const main = new RegExp(`^(${ROADS[mode]})$`);
      const passing = beside(via, LANES_RADIUS / 1000, z);
      const arriving = beside([via[0]!, via.at(-1)!], PREMISES_RADIUS / 1000, z);
      const lines = (await read(tiles, 'transportation', (tags) => main.test(highwayOf(tags)) || LANES.test(highwayOf(tags)) || (PREMISES.test(highwayOf(tags)) && tags.access !== 'no')))
        .flatMap(lineOf({}))
        .filter(inBand)
        .filter(({ points, tags }) => main.test(tags.highway!) || (LANES.test(tags.highway!) ? passing : arriving)(points))
        .map(({ reversed, points, ...line }) => ({ ...line, points: reversed ? points.toReversed() : points }));
      return connect(lines, z, true);
    },

    async spots(stops) {
      const wide = (mode: Mode) => TERMINAL_RADIUS[mode]! / 1000;
      const tiles = unique(stops.flatMap(({ at, modes }) => [...tilesIn(around(at, Math.max(NEARBY / 1000, ...(['ship', 'train', 'bus'] as const).filter((mode) => modes.includes(mode)).map(wide))), FINEST)]));
      const pois = await read(tiles, 'poi', (tags) => !!placeOf(tags), true);
      const spots = pois.flatMap(({ tags, lines }): Spot[] => lines.slice(0, 1).map(([point]) => {
        const [lon, lat] = unproject(point!, FINEST);
        return { lat, lon, tags: placeOf(tags)! };
      }));
      // 空港は点でしか載っていないので、敷地の形と組にする
      const COARSE = 10;
      const flown = unique(stops.filter(({ modes }) => modes.includes('plane')).flatMap(({ at }) => [...tilesIn(around(at, wide('plane') + 3), COARSE)]));
      const [labels, grounds] = await Promise.all([read(flown, 'aerodrome_label', ({ name }) => !!name, true), read(flown, 'aeroway', ({ class: kind }) => kind === 'aerodrome', true)]);
      for (const { tags, lines } of labels) {
        const [x, y] = lines[0]![0]!;
        const box = grounds.flatMap(({ lines }) => lines).map((ring) => [Math.min(...ring.map((p) => p[0])), Math.min(...ring.map((p) => p[1])), Math.max(...ring.map((p) => p[0])), Math.max(...ring.map((p) => p[1]))] as const).find(([left, top, right, bottom]) => x >= left && x <= right && y >= top && y <= bottom);
        const [[minlon, maxlat], [maxlon, minlat]] = [unproject([box?.[0] ?? x, box?.[1] ?? y], COARSE), unproject([box?.[2] ?? x, box?.[3] ?? y], COARSE)];
        spots.push({ bounds: { minlat, minlon, maxlat, maxlon }, tags: { name: String(tags.name), aeroway: 'aerodrome' } });
      }
      return spots;
    },

    async areas(points) {
      const areasIn = async (centres: Position[], z: number) => (await read(unique(centres.flatMap((at) => [...tilesIn(around(at, 0.5), z)])), 'place', ({ class: kind, name }) => String(kind) in AREAS && !!name, true))
        .map(({ tags, lines }) => {
          const [lon, lat] = unproject(lines[0]![0]!, z);
          return { lon, lat, tags: { name: String(tags.name), place: String(tags.class) } };
        });
      const near = await areasIn(points, FINEST);
      // 田舎では、一番細かいタイルに1つもないことがある
      const bare = points.filter((at) => !near.some(({ lon, lat, tags }) => distance(at, [lon, lat]) < AREAS[tags.place]!));
      return bare.length ? [...near, ...(await areasIn(bare, 12))] : near;
    },

    async stations(home) {
      // 約20km 四方。自宅の位置が分からないよう、区切りのよい所から取る
      const [west, south] = home.map((n) => Math.floor(n * 10) / 10) as Position;
      const found = await read([...tilesIn([west - 0.05, south - 0.05, west + 0.15, south + 0.15], 12)], 'poi', ({ class: kind, subclass, name }) => kind === 'railway' && subclass !== 'tram_stop' && subclass !== 'subway_entrance' && !!name, true);
      return found.map(({ tags, lines }) => {
        const [lon, lat] = unproject(lines[0]![0]!, 12);
        return { lat, lon, tags: { name: String(tags.name), railway: 'station' } };
      });
    },

    async coast(points, radius) {
      const z = 9;
      const seas = await read(unique(points.flatMap((p) => [...tilesIn(around(p, radius), z)])), 'water', ({ class: kind }) => kind === 'ocean', true);
      // 海の形は、タイルの端で切られている。その切り口は海岸ではない
      const cut = (a: Point, b: Point) => ([0, 1] as const).some((axis) => a[axis] === b[axis] && [0, EXTENT].some((edge) => { const off = (((a[axis] - edge) % EXTENT) + EXTENT) % EXTENT; return Math.min(off, EXTENT - off) <= 80; }));
      return seas.flatMap(({ lines }) => lines).flatMap((ring) => ring.slice(1).flatMap((b, i) => (cut(ring[i]!, b) ? [] : [{ nodes: [], tags: {}, geometry: [ring[i]!, b].map((p) => { const [lon, lat] = unproject(p, z); return { lon, lat }; }) }])));
    },
  };
}
