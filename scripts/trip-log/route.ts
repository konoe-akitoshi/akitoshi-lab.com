// 移動の1区間の線を、実際の道、線路、航路、飛行機の航跡に沿って引く。
//
// via（通った所。最初が出発地、最後が到着地）を順に通る道を、OpenStreetMap から選ぶ。
// 飛行機は、その日のその便の航跡を使い、なければ最近の便の航跡を借りる（flight.ts。航跡を引ける地図のときだけ）。
// 船は、定期航路をスマホの記録に合わせてずらす（ferry.ts）。なければ、飛行機は最短の道で、船は via を直線で結ぶ。
import type { Basis } from './basis';
import { followFerry } from './ferry';
import { PREMISES, type Atlas, type Way } from './atlas';
import { Grid, type Point } from './grid';
import { distance, greatCircle, thin, toSegment, unwrap, type Fix as Seen, type Mode, type Position } from './geo';
import { Network } from './network';
import { REACH, search } from './search';
import { fromRunwayToRunway, GLIDE, type Fix } from './runway';

/** 一方通行に従うもの */
const DRIVING = new Set<Mode>(['bus', 'car', 'taxi']);
/** 航路の端がこれより港から離れていたら、別の港の航路とみなす（km） */
const PORT = 3;
/** 通りやすさ。小さいほど選ばれやすい */
const DRIVEN = { motorway: 0.45, motorway_link: 0.6, trunk: 0.9, unclassified: 1.2, residential: 1.4 };
const WEIGHTS: Partial<Record<Mode, Record<string, number>>> = {
  bike: { residential: 1.25, unclassified: 1.1 },
  bus: DRIVEN,
  car: DRIVEN,
  taxi: DRIVEN,
};
/** 記録の線から TOLERANCE（km）より離れた道は通りにくくする。さらに FAR（km）離れると、AVOID 倍だけ重さが増す。点の間があいた所の線は、ただの直線で、道は曲がっているので、あいた距離の BOW 倍までは離れてもよい */
const TOLERANCE = 0.05;
const BOW = 0.5;
const FAR = 0.5;
const AVOID = 2;
/** 道の点の間が長いと、乗り降りする所や線路の間をつなぐ所を選べないので、両端のまわりと線路には、この間隔（km）で点を足す */
const STEP = 0.05;
/** 地図の上で離れている線路どうしは、これより近ければ、欠けか乗り換えとみなして直線でつなぐ（km） */
const GAP = 1.5;
/** 大きな駅では路線ごとに線路が離れているので、駅からこの距離（km）までの、どの線路からでも乗り降りできる。線路の外を動く分は、道のりの WALK 倍に数える */
const STATION = 0.5;
const WALK = 3;
/** 道には、一番近い所からさらにこの距離（km）までの、どこからでも出入りできる */
const KERB = 0.15;

/** 飛行機が滑走路に向きを合わせ始める、空港からの距離（km） */
const APPROACH = 30;

export const lengthOf = (path: Position[]) => path.reduce((sum, p, i) => (i ? sum + distance(path[i - 1]!, p) : 0), 0);
export const toLine = (p: Position, path: Position[]) => {
  let nearest = distance(p, path[0]!);
  for (let i = 1; i < path.length; i++) nearest = Math.min(nearest, toSegment(p, path[i - 1]!, path[i]!));
  return nearest;
};
/** a と b の間から margin（km）までにある via の線分を、番号で返す。記録が長いと、全部と比べるのでは遅い */
function nearby(via: Position[], margin: number): (a: Position, b: Position) => Set<number> {
  const right = Math.cos((via[0]![1] * Math.PI) / 180);
  const flat = ([lng, lat]: Position): Point => [lng * 111.2 * right, lat * 111.2];
  const grid = new Grid<number>(margin);
  for (let i = 1; i < via.length; i++) {
    // 斜めの長い線分は、四角で囲むと広すぎるので、分けて入れる
    const [a, b] = [flat(via[i - 1]!), flat(via[i]!)];
    const parts = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / margin));
    const at = (part: number): Point => [a[0] + ((b[0] - a[0]) * part) / parts, a[1] + ((b[1] - a[1]) * part) / parts];
    for (let part = 1; part <= parts; part++) grid.add([at(part - 1), at(part)], i);
  }
  return (from, to) => {
    const [[ax, ay], [bx, by]] = [flat(from), flat(to)];
    return grid.within([[Math.min(ax, bx) - margin, Math.min(ay, by) - margin], [Math.max(ax, bx) + margin, Math.max(ay, by) + margin]]);
  };
}

/** 記録の点から外れた1km あたりの損。歩きと自転車は、店などに寄って同じ道を戻る。乗り物は戻らないので、往復（2）より小さくして、測位の飛びへ行って戻るのをなくす */
const MISS = { onFoot: 3, riding: 1.5 };
/** avoid の道を、この倍だけ通りにくくする */
const DETOUR = 1.5;
/** avoid からこれより近い道は、同じ道とみなす（km） */
const SAME_ROAD = 0.03;

/** via を順番に通る、一番通りやすい道 */
function findRoute(ways: Way[], mode: Mode, via: Position[], avoid?: Position[]): Position[] | undefined {
  const network = new Network();
  const { at } = network;
  const numbers = new Map<number, number>();
  /** 一番通りやすい道の、1km あたりの重さ */
  let lightest = 1;
  /** via の線分ごとの、離れてもよい距離 */
  const slack = via.map((p, i) => Math.max(TOLERANCE, i ? distance(via[i - 1]!, p) * BOW : 0));
  const near = nearby(via, Math.max(...slack) + FAR);
  const avoided = avoid && nearby(avoid, SAME_ROAD);
  const ends = [via[0]!, via.at(-1)!];
  for (const { nodes, geometry, tags } of ways) {
    if (!geometry) continue;
    const kind = tags.highway ?? '';
    const oneway = DRIVING.has(mode) && (tags.oneway === 'yes' || (kind === 'motorway' && tags.oneway !== 'no'));
    const weight = (WEIGHTS[mode]?.[kind] ?? 1) * (mode === 'train' ? (tags.service ? 3 : 1) : mode !== 'walk' && PREMISES.test(kind) ? 1.6 : 1);
    lightest = Math.min(lightest, weight);
    let before = -1;
    nodes.forEach((name, i) => {
      let node = numbers.get(name);
      if (node === undefined) numbers.set(name, (node = network.add([geometry[i]!.lon, geometry[i]!.lat])));
      const last = before;
      before = node;
      if (last < 0) return;
      const [there, here] = [at[last]!, at[node]!];
      const length = distance(there, here);
      let cost = length * weight;
      const middle: Position = [(there[0] + here[0]) / 2, (there[1] + here[1]) / 2];
      if (avoided && [...avoided(middle, middle)].some((i) => toSegment(middle, avoid![i - 1]!, avoid![i]!) < SAME_ROAD)) cost *= DETOUR;
      const passing = new Set<number>();
      if (via.length > 2) {
        // 記録の線から離れた道は通りにくくする
        let off = FAR;
        for (const i of near(there, here)) {
          off = Math.min(off, toSegment(middle, via[i - 1]!, via[i]!) - slack[i]!);
          for (const point of [i - 1, i]) if (point > 0 && point < via.length - 1) passing.add(point - 1);
        }
        cost *= 1 + (Math.max(0, off) / FAR) * AVOID;
      }
      const parts = length > STEP && (mode === 'train' || ends.some((p) => toSegment(p, there, here) < STATION)) ? Math.ceil(length / STEP) : 1;
      let previous = last;
      for (let part = 1; part <= parts; part++) {
        const next = part === parts ? node : network.add([there[0] + ((here[0] - there[0]) * part) / parts, there[1] + ((here[1] - there[1]) * part) / parts]);
        const points = [...passing].filter((i) => toSegment(via[i + 1]!, at[previous]!, at[next]!) < REACH);
        const beside = points.length ? points : undefined;
        network.link(previous, next, cost / parts, beside);
        if (!oneway) network.link(next, previous, cost / parts, beside);
        previous = next;
      }
    });
  }

  /** 両方の端に一番近い集まり。開きは、端と集まりの距離 */
  const closest = () => {
    const nearest = ends.map(() => new Map<number, number>());
    for (let node = 0; node < at.length; node++) {
      const root = network.root(node);
      ends.forEach((p, i) => {
        const far = distance(p, at[node]!);
        if (far < (nearest[i]!.get(root) ?? Infinity)) nearest[i]!.set(root, far);
      });
    }
    let best = { root: -1, reach: Infinity, starts: 0, goals: 0 };
    for (const [root, starts] of nearest[0]!) {
      const goals = nearest[1]!.get(root)!;
      if (Math.max(starts, goals) < best.reach) best = { root, reach: Math.max(starts, goals), starts, goals };
    }
    return best;
  };
  const bridge = () => network.bridge(GAP, (length) => length * WALK);
  // 線路は、乗り換えのためにいつもつなぐ。道は、地図の切れ目で着けないときだけ
  if (mode === 'train') bridge();
  let { root, reach, starts, goals } = closest();
  if (mode !== 'train' && mode !== 'ship' && reach > KERB) {
    bridge();
    ({ root, reach, starts, goals } = closest());
  }
  if (root < 0 || (mode === 'ship' && reach > PORT)) return undefined;
  /** 乗り降りできる点と、そこまで歩く重さ。一番近い点が、一方通行で出入りできないことがあるので、少し広く取る */
  const platforms = (p: Position, nearest: number) => {
    const wide = mode === 'train' ? Math.max(STATION, nearest) : nearest + KERB;
    return new Map(at.flatMap((q, node) => {
      const far = distance(p, q);
      return far <= wide && network.root(node) === root ? [[node, far * WALK] as const] : [];
    }));
  };
  return search({ network, boarding: platforms(ends[0]!, starts), leaving: platforms(ends[1]!, goals), points: via.slice(1, -1), goal: ends[1]!, lightest, miss: mode === 'walk' || mode === 'bike' ? MISS.onFoot : MISS.riding });
}

export interface Move {
  mode: Mode;
  via: Position[];
  /** 時差の付いた現地の時刻（2024-12-29T08:00+09:00）。出発と到着で時差が違ってもよい */
  start: string;
  end: string;
  /** 便名が分かっているとき。その便だけを探す */
  flight?: string;
  /** 船の上のスマホの記録 */
  track?: Seen[];
  /** この道を通りにくくして引く。ほかにも通れる道があるかを調べるとき */
  avoid?: Position[];
}
export interface Drawn {
  path: Position[];
  /** 点を減らす前の、道なりの長さ（km） */
  km: number;
  /** via のうち、線から一番離れた点の距離（km） */
  off: number;
  /** 道や線路から出発地と到着地まで、直線で足した長さ。長いほう（km） */
  added: number;
  flight?: string;
  /** その日の航跡の代わりに使った、別の日の便 */
  borrowed?: { flight: string; date: string };
  /** 元にしたものの説明 */
  how: string;
  /** これより確かとはみなさない。その日の航跡でなければ guess、元にするものがなければ unknown */
  most: Basis;
}

/** 航跡がないときの、空港から空港までの線。両端のまわりだけ、滑走路に合わせて曲げる */
async function direct(from: Position, to: Position, atlas: Atlas): Promise<Position[]> {
  const path = greatCircle(from, to);
  const whole = distance(from, to);
  const approach = Math.min(APPROACH, whole / 4);
  /** 端から approach 離れた所と、その1つ沖の点。向きが分かるように2点にする */
  const near = ([airport, next]: Position[]) => [approach, approach * 1.2].map((km): Fix => {
    const t = km / distance(airport!, next!);
    return { time: 0, at: [airport![0] + (next![0] - airport![0]) * t, airport![1] + (next![1] - airport![1]) * t], altitude: km * GLIDE };
  });
  const fixes = [...near(path), ...path.slice(1, -1).map((at) => ({ time: 0, at })), ...near(path.toReversed()).reverse()];
  return fromRunwayToRunway(from, fixes, to, atlas.runways);
}

async function choose({ mode, via, start, end, flight, track = [], avoid }: Move, atlas: Atlas): Promise<Pick<Drawn, 'how' | 'most' | 'flight' | 'borrowed'> & { route?: Position[] }> {
  const ends: [Position, Position] = [via[0]!, via.at(-1)!];
  if (mode === 'plane') {
    if (!atlas.flights) return { route: await direct(...ends, atlas), flight, most: 'guess', how: '本当の航跡ではない。最短の道で結び、滑走路へは道のりが短い向きでつないだ' };
    const at = { from: ends[0], to: ends[1], start, end };
    const found = await atlas.flights.find({ ...at, flight });
    const name = found?.flight ?? flight;
    const others = found?.others.length ? `。次に近い便: ${found.others.slice(0, 3).join('、')}` : '';
    if (found?.path) return { route: found.path, flight: name, most: 'record', how: `${name} のその日の航跡（${Math.round(found.coverage * 100)}%）${others}` };
    const lack = found ? `${name} の記録が途切れているので（${Math.round(found.coverage * 100)}%）` : `${name ?? '合う便'}の記録がないので`;
    const usual = await atlas.flights.usual(at);
    if (!usual) return { route: await direct(...ends, atlas), flight: name, most: 'guess', how: `${lack}、最短の道で結び、滑走路へは道のりが短い向きでつないだ。同じ区間の最近の便も見つからない${others}` };
    const borrowed = { flight: usual.flight, date: usual.date };
    return { route: usual.path, flight: name, borrowed, most: 'guess', how: `${lack}、最近の ${usual.compared}便から選んだ ${usual.date} の ${usual.flight} の航跡${others}` };
  }
  if (mode === 'ship') {
    const scheduled = findRoute(await atlas.ways(mode, ends), mode, ends);
    if (!scheduled) return { route: via, most: 'unknown', how: '定期航路がないので、via を直線で結んだ' };
    const { route, used } = await followFerry(scheduled, track, start, end, atlas);
    return { route, most: 'guess', how: `定期航路（スマホの記録 ${track.length}点のうち ${used}点に合わせた）` };
  }
  return { route: findRoute(await atlas.ways(mode, via), mode, via, avoid), most: 'record', how: '' };
}

/** 1区間の線を引く。道がつながらなければ undefined */
export async function draw(move: Move, atlas: Atlas): Promise<Drawn | undefined> {
  const { route, ...rest } = await choose(move, atlas);
  if (!route) return undefined;
  // 道や線路は、駅や店の少し手前で終わる。前後の移動と途切れないよう、出発地と到着地まで延ばす
  const ends = [move.via[0]!, move.via.at(-1)!] as const;
  const added = Math.max(distance(ends[0], route[0]!), distance(ends[1], route.at(-1)!));
  const joined = [ends[0], ...route, ends[1]].filter((p, i, all) => i === 0 || distance(p, all[i - 1]!) > 0);
  // 飛行機と船は長く、細かい揺れは見えないので、点を多めに減らす
  const path = thin(unwrap(joined), move.mode === 'plane' || move.mode === 'ship' ? 0.05 : undefined).map((p) => p.map((n) => Number(n.toFixed(5))) as Position);
  return { ...rest, path, added, km: lengthOf(joined), off: Math.max(...move.via.map((p) => toLine(p, route))) };
}
