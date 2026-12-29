// 移動の1区間の線を、実際の道、線路、航路、飛行機の航跡に沿って引く。
//
// via（通った所。最初が出発地、最後が到着地）を順に通る道を、OpenStreetMap から選ぶ。
// 飛行機は、その日のその便の航跡を使い、なければ最近の便の航跡を借りる（flight.ts）。
// 船は、定期航路をスマホの記録に合わせてずらす（ferry.ts）。なければ、飛行機は最短の道で、船は via を直線で結ぶ。
import { followFerry } from './ferry';
import { findFlight, findUsual } from './flight';
import { overpass, type Way } from './overpass';
import { distance, greatCircle, toSegment, unwrap, type Fix, type Mode, type Position } from './geo';

const roads = (names: string) => `way[highway~"^(${names})$"]`;
const driving = roads('motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|tertiary');
const cycling = roads('trunk|primary|secondary|tertiary|unclassified|residential|cycleway');
/** 手段ごとに使う道。飛行機は道ではなく、その日の航跡を探す */
const WAYS: Partial<Record<Mode, string>> = {
  walk: roads('trunk|primary|secondary|tertiary|unclassified|residential|cycleway|footway|pedestrian|path|steps|track'),
  bike: cycling,
  bus: driving,
  car: driving,
  taxi: driving,
  train: 'way[railway~"^(rail|subway|light_rail|tram|narrow_gauge)$"]',
  ship: 'way[route=ferry]',
};
/** 航路の端がこれより港から離れていたら、別の港の航路とみなす（km） */
const PORT = 3;
/** 出発地と到着地のまわりだけで使う、駅前や空港の構内の道 */
const PREMISES = 'service|footway|pedestrian';
const PREMISES_RADIUS = 900;
/** 通りやすさ。小さいほど選ばれやすい */
const WEIGHTS: Partial<Record<Mode, Record<string, number>>> = {
  bike: { residential: 1.25, unclassified: 1.1 },
  bus: { motorway: 0.45, motorway_link: 0.6, trunk: 0.9 },
  car: { motorway: 0.45, motorway_link: 0.6, trunk: 0.9 },
  taxi: { motorway: 0.45, motorway_link: 0.6, trunk: 0.9 },
};
/** 測位の誤差を見込み、この距離（km）まで近づけば通ったとみなす */
const REACH = 0.08;
/** 道の点の間が長いと通ったかどうかを確かめられないので、この間隔（km）で点を足す */
const STEP = 0.05;
/** 測位がずれた点のために無理な往復をしないよう、この距離（km）の遠回りと引き換えに1点飛ばせる */
const SKIP = 1;
/** 線路のデータの欠けは、これより短ければ直線でつなぐ（km） */
const GAP = 1.5;

export const lengthOf = (path: Position[]) => path.reduce((sum, p, i) => (i ? sum + distance(path[i - 1]!, p) : 0), 0);
export const toLine = (p: Position, path: Position[]) => {
  let nearest = Infinity;
  for (let i = 1; i < path.length; i++) nearest = Math.min(nearest, toSegment(p, path[i - 1]!, path[i]!));
  return nearest;
};
/** 見た目が変わらない範囲（約6m）で点を減らす */
const thin = (path: Position[], tolerance = 0.006): Position[] => {
  let [far, at] = [0, 0];
  for (let i = 1; i < path.length - 1; i++) {
    const d = toSegment(path[i]!, path[0]!, path.at(-1)!);
    if (d > far) [far, at] = [d, i];
  }
  return far > tolerance ? [...thin(path.slice(0, at + 1)).slice(0, -1), ...thin(path.slice(at))] : [path[0]!, path.at(-1)!];
};

/** まわりの道を取ってくる */
function fetchWays(mode: Mode, via: Position[], cache: string): Promise<Way[]> {
  const [lngs, lats] = [via.map((p) => p[0]), via.map((p) => p[1])];
  const margin = 0.03;
  const box = [Math.min(...lats) - margin, Math.min(...lngs) - margin, Math.max(...lats) + margin, Math.max(...lngs) + margin].map((n) => n.toFixed(2));
  const around = mode === 'train' || mode === 'ship' ? [] : [via[0]!, via.at(-1)!].map(([lng, lat]) => `${roads(PREMISES)}[access!=private](around:${PREMISES_RADIUS},${lat},${lng});`);
  const query = `[out:json][timeout:60];(${WAYS[mode]}(${box});${around.join('')});out body geom;`;
  return overpass(query, cache);
}

/** 小さい順に取り出せる入れ物 */
class Queue<T> {
  #items: { cost: number; value: T }[] = [];
  get size() {
    return this.#items.length;
  }
  push(cost: number, value: T) {
    const items = this.#items;
    items.push({ cost, value });
    for (let i = items.length - 1; i > 0; ) {
      const parent = (i - 1) >> 1;
      if (items[parent]!.cost <= items[i]!.cost) break;
      [items[parent], items[i]] = [items[i]!, items[parent]!];
      i = parent;
    }
  }
  pop() {
    const items = this.#items;
    const top = items[0]!;
    const last = items.pop()!;
    if (items.length) {
      items[0] = last;
      for (let i = 0; ; ) {
        let least = i;
        for (const child of [2 * i + 1, 2 * i + 2]) if (child < items.length && items[child]!.cost < items[least]!.cost) least = child;
        if (least === i) break;
        [items[i], items[least]] = [items[least]!, items[i]!];
        i = least;
      }
    }
    return top;
  }
}

/** via を順番に通る、一番通りやすい道 */
function findRoute(ways: Way[], mode: Mode, via: Position[]): Position[] | undefined {
  const at = new Map<number, Position>();
  const links = new Map<number, [node: number, cost: number][]>();
  const link = (a: number, b: number, cost: number) => links.get(a)!.push([b, cost]);
  /** 足した点の番号。元の点と重ならないよう、負の数にする */
  let added = 0;
  for (const { nodes, geometry, tags } of ways) {
    if (!geometry) continue;
    const kind = tags.highway ?? '';
    const oneway = WAYS[mode] === driving && (tags.oneway === 'yes' || kind === 'motorway');
    const premises = mode === 'train' ? (tags.service ? 3 : 1) : mode !== 'walk' && new RegExp(`^(${PREMISES})$`).test(kind) ? 1.6 : 1;
    nodes.forEach((node, i) => {
      const here: Position = [geometry[i]!.lon, geometry[i]!.lat];
      at.set(node, here);
      if (!links.has(node)) links.set(node, []);
      if (i === 0) return;
      const before = nodes[i - 1]!;
      const there = at.get(before)!;
      let cost = distance(there, here) * (WEIGHTS[mode]?.[kind] ?? 1) * premises;
      // 記録の線から離れた道は通りにくくする
      if (via.length > 2) cost *= 1 + Math.min(2, 4 * Math.max(0, toLine([(there[0] + here[0]) / 2, (there[1] + here[1]) / 2], via) - 0.05));
      const parts = Math.ceil(distance(there, here) / STEP);
      let last = before;
      for (let part = 1; part <= parts; part++) {
        const next = part === parts ? node : --added;
        if (next !== node) {
          at.set(next, [there[0] + ((here[0] - there[0]) * part) / parts, there[1] + ((here[1] - there[1]) * part) / parts]);
          links.set(next, []);
        }
        link(last, next, cost / parts);
        if (!oneway) link(next, last, cost / parts);
        last = next;
      }
    });
  }

  // 一番大きいつながりだけを使う
  const seen = new Set<number>();
  const groups: Set<number>[] = [];
  for (const node of links.keys()) {
    if (seen.has(node)) continue;
    const group = new Set([node]);
    const rest = [node];
    while (rest.length) for (const [next] of links.get(rest.pop()!)!) if (!group.has(next)) group.add(next) && rest.push(next);
    group.forEach((member) => seen.add(member));
    groups.push(group);
  }
  /** 出発地と到着地のうち、遠いほうまでの距離 */
  const reach = (group: Set<number>) => Math.max(...[via[0]!, via.at(-1)!].map((p) => [...group].reduce((least, node) => Math.min(least, distance(at.get(node)!, p)), Infinity)));
  // 航路は1本ずつ離れているので、両方の港に届くものを選ぶ
  if (mode === 'ship') groups.sort((a, b) => reach(a) - reach(b));
  else groups.sort((a, b) => b.size - a.size);
  const network = groups[0];
  if (!network || (mode === 'ship' && reach(network) > PORT)) return undefined;
  if (mode === 'train') {
    // 全部の点を比べると大きな街では遅いので、GAP より広いマス目に分け、隣のマスまでを見る
    const width = GAP / 111 / Math.cos((Math.min(85, Math.abs(via[0]![1]) + 5) * Math.PI) / 180);
    const cell = ([lng, lat]: Position, right = 0, up = 0) => `${Math.floor(lng / width) + right}/${Math.floor(lat / (GAP / 111)) + up}`;
    const cells = new Map<string, number[]>();
    const place = (node: number) => {
      const key = cell(at.get(node)!);
      if (!cells.get(key)?.push(node)) cells.set(key, [node]);
    };
    network.forEach(place);
    const around = (p: Position) => [-1, 0, 1].flatMap((right) => [-1, 0, 1].flatMap((up) => cells.get(cell(p, right, up)) ?? []));
    for (const group of groups.slice(1).filter(({ size }) => size > 100)) {
      let gap: { length: number; from: number; to: number } | undefined;
      for (const from of group) for (const to of around(at.get(from)!)) {
        const length = distance(at.get(from)!, at.get(to)!);
        if (length < (gap?.length ?? GAP)) gap = { length, from, to };
      }
      if (!gap) continue;
      link(gap.from, gap.to, gap.length);
      link(gap.to, gap.from, gap.length);
      group.forEach((node) => {
        network.add(node);
        place(node);
      });
    }
  }

  const nearest = (p: Position) => [...network].reduce((best, node) => (distance(at.get(node)!, p) < distance(at.get(best)!, p) ? node : best));
  const [start, goal] = [nearest(via[0]!), nearest(via.at(-1)!)];
  const points = via.slice(1, -1).filter((p) => distance(at.get(nearest(p))!, p) < REACH);
  /** この場所まで来たとき、何個目の点まで通ったことになるか */
  const passed = (node: number, count: number) => {
    while (count < points.length && distance(at.get(node)!, points[count]!) < REACH) count++;
    return count;
  };

  // 「今いる場所」と「通った点の数」の組で、一番安い道を探す
  const key = (node: number, count: number) => `${node}/${count}`;
  const costs = new Map<string, number>();
  const previous = new Map<string, string>();
  const queue = new Queue<{ node: number; count: number }>();
  const visit = (cost: number, node: number, count: number, from?: string) => {
    const id = key(node, count);
    if (cost >= (costs.get(id) ?? Infinity)) return;
    costs.set(id, cost);
    if (from) previous.set(id, from);
    queue.push(cost, { node, count });
  };
  visit(0, start, passed(start, 0));
  while (queue.size) {
    const { cost, value: { node, count } } = queue.pop();
    const id = key(node, count);
    if (cost > costs.get(id)!) continue;
    if (node === goal && count === points.length) {
      const path: Position[] = [];
      for (let step: string | undefined = id; step; step = previous.get(step)) path.unshift(at.get(Number(step.split('/')[0]))!);
      return path;
    }
    if (count < points.length) visit(cost + SKIP, node, passed(node, count + 1), id);
    for (const [next, length] of links.get(node)!) visit(cost + length, next, passed(next, count), id);
  }
  return undefined;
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
  track?: Fix[];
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

async function choose({ mode, via, start, end, flight, track = [] }: Move, cache: string): Promise<Pick<Drawn, 'how' | 'flight' | 'borrowed'> & { route?: Position[] }> {
  const ends: [Position, Position] = [via[0]!, via.at(-1)!];
  if (mode === 'plane') {
    const at = { from: ends[0], to: ends[1], start, end, cache };
    const found = await findFlight({ ...at, flight });
    const name = found?.flight ?? flight;
    const others = found?.others.length ? `。次に近い便: ${found.others.slice(0, 3).join('、')}` : '';
    if (found?.path) return { route: found.path, flight: name, how: `${name} のその日の航跡（${Math.round(found.coverage * 100)}%）${others}` };
    const lack = found ? `${name} の記録が途切れているので（${Math.round(found.coverage * 100)}%）` : `${name ?? '合う便'}の記録がないので`;
    const usual = await findUsual(at);
    if (!usual) return { route: greatCircle(...ends), flight: name, how: `${lack}、最短の道で結んだ。同じ区間の最近の便も見つからない${others}` };
    const borrowed = { flight: usual.flight, date: usual.date };
    return { route: usual.path, flight: name, borrowed, how: `${lack}、最近の ${usual.compared}便から選んだ ${usual.date} の ${usual.flight} の航跡${others}` };
  }
  if (mode === 'ship') {
    const scheduled = findRoute(await fetchWays(mode, ends, cache), mode, ends);
    if (!scheduled) return { route: via, how: '定期航路がないので、via を直線で結んだ' };
    const { route, used } = await followFerry(scheduled, track, start, end, cache);
    return { route: [ends[0], ...route, ends[1]], how: `定期航路（スマホの記録 ${track.length}点のうち ${used}点に合わせた）` };
  }
  return { route: findRoute(await fetchWays(mode, via, cache), mode, via), how: '' };
}

/** 1区間の線を引く。道がつながらなければ undefined */
export async function draw(move: Move, cache: string): Promise<Drawn | undefined> {
  const { route, ...rest } = await choose(move, cache);
  if (!route) return undefined;
  // 飛行機と船は長く、細かい揺れは見えないので、点を多めに減らす
  const path = thin(unwrap(route), move.mode === 'plane' || move.mode === 'ship' ? 0.05 : undefined).map((p) => p.map((n) => Number(n.toFixed(5))) as Position);
  return { ...rest, path, km: lengthOf(route), off: Math.max(...move.via.map((p) => toLine(p, route))) };
}
