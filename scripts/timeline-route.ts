// 旅のログの線を、実際の道、線路、航路、飛行機の航跡に沿って引き直す。
//
//   bun scripts/timeline-route.ts <記事のフォルダ名> [区間の番号（0から）...]
//
// timeline.geojson の各区間の via（通った所。最初が出発地、最後が到着地）を順に通る道を、OpenStreetMap から選び、
// geometry に書く。via がなければ、今の geometry を via として残してから引く。道筋を直したいときは via だけを直す。
//
// 飛行機は、その日のその便の航跡を探す（lib/flight.ts）。見つけた便名は flight に書く。便名が分かっているときは、
// 先に flight を書いておくと、その便だけを探す。記録が途切れている便は、航跡を使わない。船は、その日の航跡を無料で公開している所が
// 見つかっていないので、OpenStreetMap の定期航路を、船から撮った写真の位置に合わせて使う。どちらも、なければ via を直線で結ぶ。
//
// 結果の「ずれ」が大きいか、「道なり」と記録の距離が大きく違うときは、via が間違っているか、記録が抜けている。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { findFlight } from './lib/flight';
import { distance, format, toSegment, type Position } from './lib/timeline';
import { modeNames, type Mode } from '../src/components/blog/timeline/modes';

interface Way {
  nodes: number[];
  geometry?: { lat: number; lon: number }[];
  tags: Record<string, string>;
}

const CACHE = 'node_modules/.cache/timeline';
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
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

const lengthOf = (path: Position[]) => path.reduce((sum, p, i) => (i ? sum + distance(path[i - 1]!, p) : 0), 0);
const toLine = (p: Position, path: Position[]) => {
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

/** まわりの道を取ってくる。同じ範囲は手元に残したものを使う */
async function fetchWays(mode: Mode, via: Position[]): Promise<Way[]> {
  const [lngs, lats] = [via.map((p) => p[0]), via.map((p) => p[1])];
  const margin = 0.03;
  const box = [Math.min(...lats) - margin, Math.min(...lngs) - margin, Math.max(...lats) + margin, Math.max(...lngs) + margin].map((n) => n.toFixed(2));
  const around = mode === 'train' || mode === 'ship' ? [] : [via[0]!, via.at(-1)!].map(([lng, lat]) => `${roads(PREMISES)}[access!=private](around:${PREMISES_RADIUS},${lat},${lng});`);
  const query = `[out:json][timeout:60];(${WAYS[mode]}(${box});${around.join('')});out body geom;`;
  const file = `${CACHE}/${createHash('sha1').update(query).digest('hex')}.json`;
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')).elements;

  // 混んでいると断られるので、間をあけて何度か頼む
  for (const [attempt, server] of [...SERVERS, ...SERVERS, ...SERVERS].entries()) {
    if (attempt >= SERVERS.length) await new Promise((done) => setTimeout(done, 5_000));
    const response = await fetch(server, {
      method: 'POST',
      headers: { 'User-Agent': 'timeline-route-script/1.0', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `data=${encodeURIComponent(query)}`,
      signal: AbortSignal.timeout(75_000),
    }).catch(() => undefined);
    if (!response?.ok) continue;
    const text = await response.text();
    mkdirSync(CACHE, { recursive: true });
    writeFileSync(file, text);
    return JSON.parse(text).elements;
  }
  throw new Error('OpenStreetMap の道を取得できませんでした。少し待ってやり直してください');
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
    for (const group of groups.slice(1).filter(({ size }) => size > 100)) {
      let gap: { length: number; from: number; to: number } | undefined;
      for (const from of group) for (const to of network) {
        const length = distance(at.get(from)!, at.get(to)!);
        if (length < (gap?.length ?? GAP)) gap = { length, from, to };
      }
      if (!gap) continue;
      link(gap.from, gap.to, gap.length);
      link(gap.to, gap.from, gap.length);
      group.forEach((node) => network.add(node));
      console.log(`  線路のデータの欠け ${gap.length.toFixed(2)}km を直線でつないだ`);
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

/** 航路を、その日に本当にいた場所（船から撮った写真の位置）を通るようにずらす。間のずれは、なだらかにつなぐ */
function through(route: Position[], fixes: Position[]): Position[] {
  const along = [0];
  for (let i = 1; i < route.length; i++) along.push(along[i - 1]! + distance(route[i - 1]!, route[i]!));
  const pins = [{ at: 0, shift: [0, 0] }];
  for (const fix of fixes) {
    const i = route.reduce((best, p, j) => (distance(p, fix) < distance(route[best]!, fix) ? j : best), 0);
    // 船は戻らないので、前の写真より手前になる点は測位のずれとみなす
    if (along[i]! > pins.at(-1)!.at && i < route.length - 1) pins.push({ at: along[i]!, shift: [fix[0] - route[i]![0], fix[1] - route[i]![1]] });
  }
  pins.push({ at: along.at(-1)!, shift: [0, 0] });
  return route.map((p, i) => {
    const next = Math.max(1, pins.findIndex(({ at }) => at >= along[i]!));
    const [a, b] = [pins[next - 1]!, pins[next]!];
    const t = (along[i]! - a.at) / (b.at - a.at || 1);
    return [p[0] + a.shift[0]! + (b.shift[0]! - a.shift[0]!) * t, p[1] + a.shift[1]! + (b.shift[1]! - a.shift[1]!) * t];
  });
}

/** 1区間の線。元にしたものの説明も返す */
async function draw(mode: Mode, via: Position[], properties: any): Promise<{ route?: Position[]; how: string }> {
  const ends: [Position, Position] = [via[0]!, via.at(-1)!];
  if (mode === 'plane') {
    const { start, end, flight } = properties;
    const found = await findFlight({ from: ends[0], to: ends[1], start, end, flight, cache: CACHE });
    if (!found) return { route: via, how: `${flight ?? '合う便'}の記録がないので、via を直線で結んだ` };
    properties.flight = found.flight;
    const others = found.others.length ? `。次に近い便: ${found.others.slice(0, 3).join('、')}` : '';
    const part = `${Math.round(found.coverage * 100)}%`;
    return found.path
      ? { route: found.path, how: `${found.flight} のその日の航跡（${part}）${others}` }
      : { route: via, how: `${found.flight} の記録が途切れているので（${part}）、via を直線で結んだ${others}` };
  }
  if (mode === 'ship') {
    // via の途中は手で補った点のこともあるので、港だけを使う
    const route = findRoute(await fetchWays(mode, via), mode, ends);
    const { start, end } = properties;
    // place で置き直した写真は、測位が飛んでいることがあるので使わない
    const fixes: Position[] = features
      .filter(({ properties: { photo, time, place } }: any) => photo && !place && time > start && time < end)
      .sort((a: any, b: any) => a.properties.time.localeCompare(b.properties.time))
      .map(({ geometry }: any) => geometry.coordinates);
    return route ? { route: [ends[0], ...through(route, fixes), ends[1]], how: `定期航路（船から撮った写真 ${fixes.length}枚の位置に合わせた）` } : { route: via, how: '定期航路がないので、via を直線で結んだ' };
  }
  return { route: findRoute(await fetchWays(mode, via), mode, via), how: '' };
}

const [slug, ...only] = process.argv.slice(2);
if (!slug) {
  console.error('usage: bun scripts/timeline-route.ts <記事のフォルダ名> [区間の番号...]');
  process.exit(1);
}
const file = `src/content/blog/${slug}/timeline.geojson`;
const { features } = JSON.parse(readFileSync(file, 'utf8'));
const legs = features.filter((feature: any) => feature.geometry.type === 'LineString');
let failed = false;

for (const [i, { properties, geometry }] of legs.entries()) {
  if (only.length && !only.includes(String(i))) continue;
  const mode: Mode = properties.mode;
  if (!modeNames.includes(mode)) throw new Error(`${i}番目の区間の mode「${mode}」は使えません（${modeNames.join(' / ')}）`);
  const via: Position[] = (properties.via ??= geometry.coordinates);
  const name = `${i} ${mode} ${properties.from}→${properties.to}`;
  const { route, how } = await draw(mode, via, properties);
  if (!route) {
    failed = true;
    console.error(`${name}: 道がつながりません。via を直してください（線は前のまま）`);
    continue;
  }
  // 飛行機と船は長く、細かい揺れは見えないので、点を多めに減らす
  geometry.coordinates = thin(route, mode === 'plane' || mode === 'ship' ? 0.05 : undefined).map((p) => p.map((n) => Number(n.toFixed(5))));
  const length = lengthOf(route);
  properties.km ??= Number(length.toFixed(length < 1 ? 2 : length < 10 ? 1 : 0));
  const worst = Math.max(...via.map((p) => toLine(p, route)));
  console.log(`${name}: 記録 ${properties.km}km / 道なり ${length.toFixed(1)}km / 直線 ${distance(via[0]!, via.at(-1)!).toFixed(1)}km / via との最大のずれ ${worst.toFixed(2)}km / ${geometry.coordinates.length}点${how && ` / ${how}`}`);
}
writeFileSync(file, format(features));
if (failed) process.exit(1);
