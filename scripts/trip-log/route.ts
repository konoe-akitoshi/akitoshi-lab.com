// 移動の1区間の線を、実際の道、線路、航路、飛行機の航跡に沿って引く。
//
// via（通った所。最初が出発地、最後が到着地）を順に通る道を、OpenStreetMap から選ぶ。
// 飛行機は、その日のその便の航跡を使い、なければ最近の便の航跡を借りる（flight.ts。航跡を引ける地図のときだけ）。
// 船は、定期航路をスマホの記録に合わせてずらす（ferry.ts）。なければ、飛行機は最短の道で、船は via を直線で結ぶ。
import { followFerry } from './ferry';
import { PREMISES, type Atlas, type Way } from './atlas';
import { Grid, type Point } from './grid';
import { distance, greatCircle, thin, toSegment, unwrap, type Fix as Seen, type Mode, type Position } from './geo';
import { fromRunwayToRunway, GLIDE, type Fix } from './runway';

/** 一方通行に従うもの */
const DRIVING = new Set<Mode>(['bus', 'car', 'taxi']);
/** 航路の端がこれより港から離れていたら、別の港の航路とみなす（km） */
const PORT = 3;
/** 通りやすさ。小さいほど選ばれやすい */
const WEIGHTS: Partial<Record<Mode, Record<string, number>>> = {
  bike: { residential: 1.25, unclassified: 1.1 },
  bus: { motorway: 0.45, motorway_link: 0.6, trunk: 0.9 },
  car: { motorway: 0.45, motorway_link: 0.6, trunk: 0.9 },
  taxi: { motorway: 0.45, motorway_link: 0.6, trunk: 0.9 },
};
/** 測位の誤差を見込み、この距離（km）まで近づけば通ったとみなす */
const REACH = 0.08;
/** 記録の線から TOLERANCE（km）より離れた道は通りにくくする。さらに FAR（km）離れると、AVOID 倍だけ重さが増す */
const TOLERANCE = 0.05;
const FAR = 0.5;
const AVOID = 2;
/** 道の点の間が長いと、乗り降りする所や線路の間をつなぐ所を選べないので、両端のまわりと線路には、この間隔（km）で点を足す */
const STEP = 0.05;
/** 測位がずれた点のために無理な往復をしないよう、この距離（km）の遠回りと引き換えに1点飛ばせる */
const SKIP = 1;
/** 地図の上で離れている線路どうしは、これより近ければ、欠けか乗り換えとみなして直線でつなぐ（km） */
const GAP = 1.5;
/** 大きな駅では路線ごとに線路が離れているので、駅からこの距離（km）までの、どの線路からでも乗り降りできる。線路の外を動く分は、道のりの WALK 倍に数える */
const STATION = 0.5;
const WALK = 3;

/** 飛行機が滑走路に向きを合わせ始める、空港からの距離（km） */
const APPROACH = 30;

export const lengthOf = (path: Position[]) => path.reduce((sum, p, i) => (i ? sum + distance(path[i - 1]!, p) : 0), 0);
export const toLine = (p: Position, path: Position[]) => {
  let nearest = Infinity;
  for (let i = 1; i < path.length; i++) nearest = Math.min(nearest, toSegment(p, path[i - 1]!, path[i]!));
  return nearest;
};
/** 点から margin（km）までにある via の線分を、番号で返す。記録が長いと、全部と比べるのでは遅い */
function nearby(via: Position[], margin: number): (p: Position) => Set<number> {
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
  return (p) => grid.near(flat(p), margin);
}

/** 小さい順に番号を取り出せる入れ物 */
class Queue {
  #costs: number[] = [];
  #ids: number[] = [];
  get size() {
    return this.#ids.length;
  }
  push(cost: number, id: number) {
    const [costs, ids] = [this.#costs, this.#ids];
    let i = ids.length;
    for (; i > 0; ) {
      const parent = (i - 1) >> 1;
      if (costs[parent]! <= cost) break;
      costs[i] = costs[parent]!;
      ids[i] = ids[parent]!;
      i = parent;
    }
    costs[i] = cost;
    ids[i] = id;
  }
  pop(): number {
    const [costs, ids] = [this.#costs, this.#ids];
    const top = ids[0]!;
    const [cost, id] = [costs.pop()!, ids.pop()!];
    const size = ids.length;
    if (size) {
      let i = 0;
      for (;;) {
        let child = 2 * i + 1;
        if (child >= size) break;
        if (child + 1 < size && costs[child + 1]! < costs[child]!) child++;
        if (costs[child]! >= cost) break;
        costs[i] = costs[child]!;
        ids[i] = ids[child]!;
        i = child;
      }
      costs[i] = cost;
      ids[i] = id;
    }
    return top;
  }
}

/** 点と、点から点への向きのあるつながり */
class Network {
  at: Position[] = [];
  #first: number[] = [];
  #next: number[] = [];
  #to: number[] = [];
  #cost: number[] = [];
  #from: number[] = [];
  /** そのつながりのそばにある、記録の点の番号 */
  #beside: (number[] | undefined)[] = [];
  add(p: Position) {
    this.#first.push(-1);
    return this.at.push(p) - 1;
  }
  link(a: number, b: number, cost: number, beside?: number[]) {
    this.#next.push(this.#first[a]!);
    this.#first[a] = this.#to.push(b) - 1;
    this.#cost.push(cost);
    this.#from.push(a);
    this.#beside.push(beside);
  }
  each(node: number, visit: (to: number, cost: number, beside?: number[]) => void) {
    for (let i = this.#first[node]!; i >= 0; i = this.#next[i]!) visit(this.#to[i]!, this.#cost[i]!, this.#beside[i]);
  }
  /** 互いに行き来できる点の集まり。一方通行で出られない所や入れない所は、別の集まりになる */
  groups(): number[][] {
    const size = this.at.length;
    const order: number[] = [];
    const seen = new Uint8Array(size);
    const edge = Int32Array.from(this.#first);
    for (let root = 0; root < size; root++) {
      if (seen[root]) continue;
      seen[root] = 1;
      const stack = [root];
      while (stack.length) {
        const node = stack.at(-1)!;
        const i = edge[node]!;
        if (i < 0) {
          order.push(stack.pop()!);
          continue;
        }
        edge[node] = this.#next[i]!;
        const to = this.#to[i]!;
        if (!seen[to]) {
          seen[to] = 1;
          stack.push(to);
        }
      }
    }
    // 逆向きにたどる
    const [first, next] = [new Int32Array(size).fill(-1), new Int32Array(this.#to.length)];
    this.#to.forEach((to, i) => {
      next[i] = first[to]!;
      first[to] = i;
    });
    const groups: number[][] = [];
    for (const root of order.reverse()) {
      if (seen[root] === 2) continue;
      seen[root] = 2;
      const group = [root];
      for (let k = 0; k < group.length; k++) for (let i = first[group[k]!]!; i >= 0; i = next[i]!) {
        const from = this.#from[i]!;
        if (seen[from] === 2) continue;
        seen[from] = 2;
        group.push(from);
      }
      groups.push(group);
    }
    return groups;
  }
}

/** 離れている線路どうしを、GAP 四方のマスごとに、一番近い所でつなぐ。どの路線を使うかは、つないだ後の道のりで決まる */
function bridge(network: Network) {
  const { at } = network;
  if (!at.length) return;
  const groups = network.groups();
  const groupOf = new Int32Array(at.length);
  groups.forEach((group, i) => group.forEach((node) => (groupOf[node] = i)));
  const [up, right] = [GAP / 111.2, GAP / 111.2 / Math.cos((Math.max(...[at[0]!, at.at(-1)!].map(([, lat]) => Math.abs(lat))) * Math.PI) / 180)];
  const cells = new Map<string, number[]>();
  const cellOf = ([lng, lat]: Position) => [Math.floor(lng / right), Math.floor(lat / up)] as const;
  at.forEach((p, node) => {
    const key = cellOf(p).join();
    if (!cells.get(key)?.push(node)) cells.set(key, [node]);
  });
  for (const inside of cells.values()) {
    const [x, y] = cellOf(at[inside[0]!]!);
    const around = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].flatMap((dy) => cells.get([x + dx, y + dy].join()) ?? []));
    /** 線路の組ごとの、一番近い所 */
    const gaps = new Map<number, { length: number; from: number; to: number }>();
    for (const from of inside) for (const to of around) {
      if (groupOf[from]! >= groupOf[to]!) continue;
      const length = distance(at[from]!, at[to]!);
      const pair = groupOf[from]! * groups.length + groupOf[to]!;
      if (length < (gaps.get(pair)?.length ?? GAP)) gaps.set(pair, { length, from, to });
    }
    for (const { length, from, to } of gaps.values()) {
      network.link(from, to, length * WALK);
      network.link(to, from, length * WALK);
    }
  }
}

/** via を順番に通る、一番通りやすい道 */
function findRoute(ways: Way[], mode: Mode, via: Position[]): Position[] | undefined {
  const network = new Network();
  const { at } = network;
  const numbers = new Map<number, number>();
  /** 一番通りやすい道の、1km あたりの重さ */
  let lightest = 1;
  const near = nearby(via, TOLERANCE + FAR);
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
      // 記録の線から離れた道は通りにくくする
      const middle: Position = [(there[0] + here[0]) / 2, (there[1] + here[1]) / 2];
      // 長いつながりは、真ん中から遠い点のそばも通る
      const beside = length < FAR ? near(middle) : via.keys();
      const passing = new Set<number>();
      if (via.length > 2) {
        let off = FAR + TOLERANCE;
        for (const i of beside) {
          if (i > 0) off = Math.min(off, toSegment(middle, via[i - 1]!, via[i]!));
          for (const point of [i - 1, i]) if (point > 0 && point < via.length - 1) passing.add(point);
        }
        cost *= 1 + (Math.max(0, off - TOLERANCE) / FAR) * AVOID;
      }
      const parts = length > STEP && (mode === 'train' || ends.some((p) => toSegment(p, there, here) < STATION)) ? Math.ceil(length / STEP) : 1;
      let previous = last;
      for (let part = 1; part <= parts; part++) {
        const next = part === parts ? node : network.add([there[0] + ((here[0] - there[0]) * part) / parts, there[1] + ((here[1] - there[1]) * part) / parts]);
        const points = [...passing].filter((i) => toSegment(via[i]!, at[previous]!, at[next]!) < REACH);
        const beside = points.length ? points : undefined;
        network.link(previous, next, cost / parts, beside);
        if (!oneway) network.link(next, previous, cost / parts, beside);
        previous = next;
      }
    });
  }

  if (mode === 'train') bridge(network);
  // 両方の端に届くつながりを使う。測位の誤差の範囲で同じくらい近ければ、長いほう
  const groups = network.groups().map((group) => ({
    group,
    reach: Math.max(...ends.map((p) => group.reduce((least, node) => Math.min(least, distance(at[node]!, p)), Infinity))),
  }));
  const closest = groups.reduce((least, { reach }) => Math.min(least, reach), Infinity);
  if (!groups.length || (mode === 'ship' && closest > PORT)) return undefined;
  const lengthOf = (group: number[]) => {
    let sum = 0;
    for (const node of group) network.each(node, (to) => (sum += distance(at[node]!, at[to]!)));
    return sum;
  };
  const usable = groups.filter(({ reach }) => reach <= closest + REACH).map(({ group }) => ({ group, length: lengthOf(group) })).reduce((best, other) => (other.length > best.length ? other : best)).group;

  const nearest = (p: Position) => {
    let [best, least] = [usable[0]!, Infinity];
    for (const node of usable) {
      const far = distance(at[node]!, p);
      if (far < least) [best, least] = [node, far];
    }
    return { node: best, far: least };
  };
  /** 乗り降りできる点と、そこまで歩く重さ */
  const platforms = (p: Position) => {
    const { node: near } = nearest(p);
    if (mode !== 'train') return new Map([[near, 0]]);
    return new Map(usable.map((node) => [node, distance(at[node]!, p)] as const).filter(([node, far]) => node === near || far < STATION).map(([node, far]) => [node, far * WALK]));
  };
  const [boarding, leaving] = [platforms(via[0]!), platforms(via.at(-1)!)];
  // 使えるつながりのそばにある点だけを、順に通る
  const reachable = new Set<number>();
  for (const node of usable) network.each(node, (_, __, beside) => beside?.forEach((i) => reachable.add(i)));
  const order = [...reachable].sort((a, b) => a - b);
  const points = order.map((i) => via[i]!);
  /** この場所にいるとき、何個目の点まで通ったことになるか */
  const passed = (node: number, count: number) => {
    while (count < points.length && distance(at[node]!, points[count]!) < REACH) count++;
    return count;
  };
  /** つながりを1つ進んだとき、何個目の点まで通ったことになるか */
  const along = (beside: number[] | undefined, count: number) => {
    while (beside?.includes(order[count]!)) count++;
    return count;
  };

  // 残りの重さは、どう通ってもこれより小さくならない。目的地のほうから先に調べるために使う
  const goals = [...leaving.keys()].map((node) => at[node]!);
  const slack = Math.max(...goals.map((p) => distance(p, via.at(-1)!)));
  /** 点 i を通ってから着くまで */
  const rest: number[] = [];
  const left = (p: Position, count: number, blur: number) => {
    let least = (points.length - count) * SKIP + Math.max(0, distance(p, via.at(-1)!) - slack - blur) * lightest;
    for (let i = count; i < points.length && (i - count) * SKIP < least; i++) least = Math.min(least, (i - count) * SKIP + Math.max(0, distance(p, points[i]!) - REACH - blur) * lightest + rest[i]!);
    return least;
  };
  for (let i = points.length - 1; i >= 0; i--) rest[i] = left(points[i]!, i + 1, REACH);

  // 「今いる場所」と「通った点の数」の組で、一番安い道を探す
  const [nodes, counts, costs, froms]: number[][] = [[], [], [], []];
  /** その場所に来た組を、新しいものから順にたどる */
  const newest = new Int32Array(at.length).fill(-1);
  const older: number[] = [];
  /** もっと多くの点を、もっと安く通って来た組があるか。あれば、調べても無駄 */
  const beaten = (node: number, count: number, cost: number) => {
    for (let id = newest[node]!; id >= 0; id = older[id]!) if (counts[id]! >= count && costs[id]! < cost) return true;
    return false;
  };
  const queue = new Queue();
  const visit = (cost: number, node: number, count: number, from: number) => {
    // 同じ重さの組を何度も入れないよう、計算の誤差のぶんだけ厳しく比べる
    if (beaten(node, count, cost + 1e-9)) return;
    const id = nodes.push(node) - 1;
    counts.push(count);
    costs.push(cost);
    froms.push(from);
    older.push(newest[node]!);
    newest[node] = id;
    queue.push(cost + left(at[node]!, count, 0), id);
  };
  for (const [node, walk] of boarding) visit(walk, node, passed(node, 0), -1);
  /** 着いた組と、降りて歩く分まで入れた重さ */
  let arrived: { id: number; cost: number } | undefined;
  while (queue.size) {
    const id = queue.pop();
    const [node, count, cost] = [nodes[id]!, counts[id]!, costs[id]!];
    if (arrived && cost + left(at[node]!, count, 0) >= arrived.cost) break;
    if (beaten(node, count, cost)) continue;
    if (count === points.length && leaving.has(node) && cost + leaving.get(node)! < (arrived?.cost ?? Infinity)) arrived = { id, cost: cost + leaving.get(node)! };
    if (count < points.length) visit(cost + SKIP, node, passed(node, count + 1), id);
    network.each(node, (to, length, beside) => visit(cost + length, to, along(beside, count), id));
  }
  if (!arrived) return undefined;
  const path: Position[] = [];
  for (let id = arrived.id; id >= 0; id = froms[id]!) path.push(at[nodes[id]!]!);
  return path.reverse();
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
}
export interface Drawn {
  path: Position[];
  /** 点を減らす前の、道なりの長さ（km） */
  km: number;
  /** via のうち、線から一番離れた点の距離（km） */
  off: number;
  flight?: string;
  /** その日の航跡の代わりに使った、別の日の便 */
  borrowed?: { flight: string; date: string };
  /** 元にしたものの説明 */
  how: string;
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

async function choose({ mode, via, start, end, flight, track = [] }: Move, atlas: Atlas): Promise<Pick<Drawn, 'how' | 'flight' | 'borrowed'> & { route?: Position[] }> {
  const ends: [Position, Position] = [via[0]!, via.at(-1)!];
  if (mode === 'plane') {
    if (!atlas.flights) return { route: await direct(...ends, atlas), flight, how: '本当の航跡ではない。最短の道で結び、滑走路へは道のりが短い向きでつないだ' };
    const at = { from: ends[0], to: ends[1], start, end };
    const found = await atlas.flights.find({ ...at, flight });
    const name = found?.flight ?? flight;
    const others = found?.others.length ? `。次に近い便: ${found.others.slice(0, 3).join('、')}` : '';
    if (found?.path) return { route: found.path, flight: name, how: `${name} のその日の航跡（${Math.round(found.coverage * 100)}%）${others}` };
    const lack = found ? `${name} の記録が途切れているので（${Math.round(found.coverage * 100)}%）` : `${name ?? '合う便'}の記録がないので`;
    const usual = await atlas.flights.usual(at);
    if (!usual) return { route: await direct(...ends, atlas), flight: name, how: `${lack}、最短の道で結び、滑走路へは道のりが短い向きでつないだ。同じ区間の最近の便も見つからない${others}` };
    const borrowed = { flight: usual.flight, date: usual.date };
    return { route: usual.path, flight: name, borrowed, how: `${lack}、最近の ${usual.compared}便から選んだ ${usual.date} の ${usual.flight} の航跡${others}` };
  }
  if (mode === 'ship') {
    const scheduled = findRoute(await atlas.ways(mode, ends), mode, ends);
    if (!scheduled) return { route: via, how: '定期航路がないので、via を直線で結んだ' };
    const { route, used } = await followFerry(scheduled, track, start, end, atlas);
    return { route: [ends[0], ...route, ends[1]], how: `定期航路（スマホの記録 ${track.length}点のうち ${used}点に合わせた）` };
  }
  return { route: findRoute(await atlas.ways(mode, via), mode, via), how: '' };
}

/** 1区間の線を引く。道がつながらなければ undefined */
export async function draw(move: Move, atlas: Atlas): Promise<Drawn | undefined> {
  const { route, ...rest } = await choose(move, atlas);
  if (!route) return undefined;
  // 飛行機と船は長く、細かい揺れは見えないので、点を多めに減らす
  const path = thin(unwrap(route), move.mode === 'plane' || move.mode === 'ship' ? 0.05 : undefined).map((p) => p.map((n) => Number(n.toFixed(5))) as Position);
  return { ...rest, path, km: lengthOf(route), off: Math.max(...move.via.map((p) => toLine(p, route))) };
}
