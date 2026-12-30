// 記録の点に沿う、一番安い道を探す（A*）。
//
// 記録の点には誤差があるので、必ず通るのではなく、通らなければ外れた距離に応じて損をするとみなす。
// 損（miss）が往復の道のり（2）より小さければ、1点だけのために行って戻ることはない。点が並んでいれば、寄り道したほうが安い。
import { distance, type Position } from './geo';
import type { Network } from './network';

/** 測位の誤差を見込み、この距離（km）まで近づけば通ったとみなす */
export const REACH = 0.08;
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
    while (i > 0) {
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

export interface Search {
  network: Network;
  /** 出発地と到着地の、乗り降りできる点と、そこまで動く重さ */
  boarding: Map<number, number>;
  leaving: Map<number, number>;
  /** 途中の記録の点。Network の beside の番号は、この並びの番号 */
  points: Position[];
  goal: Position;
  /** 一番通りやすい道の、1km あたりの重さ */
  lightest: number;
  /** 記録の点から外れた1km あたりの損 */
  miss: number;
}

export function search({ network, boarding, leaving, points, goal, lightest, miss }: Search): Position[] | undefined {
  const { at } = network;
  /** この場所にいるとき、何個目の点まで通ったことになるか */
  const passed = (node: number, count: number) => {
    while (count < points.length && distance(at[node]!, points[count]!) < REACH) count++;
    return count;
  };

  // 残りの重さは、点を順にたどる直線より小さくならない。点を飛ばしても、外れた分の損が、縮まる往復の分を上回る
  const pace = Math.min(lightest, miss / 2);
  const stops = [...points, goal];
  /** 点 i から着くまで */
  const rest = new Float64Array(stops.length);
  for (let i = stops.length - 2; i >= 0; i--) rest[i] = rest[i + 1]! + Math.max(0, distance(stops[i]!, stops[i + 1]!) - 2 * REACH) * pace;
  const left = (node: number, count: number) => Math.max(0, distance(at[node]!, stops[count]!) - REACH) * pace + rest[count]!;

  // 「今いる場所」と「済んだ点の数」の組で、一番安い道を探す
  const [nodes, counts, costs, froms]: number[][] = [[], [], [], []];
  /** その場所に来た組を、新しいものから順にたどる */
  const newest = new Int32Array(at.length).fill(-1);
  const older: number[] = [];
  /** もっと多くの点を済ませて、もっと安く来た組があるか。あれば、調べても無駄 */
  const beaten = (node: number, count: number, cost: number) => {
    for (let id = newest[node]!; id >= 0; id = older[id]!) if (counts[id]! >= count && costs[id]! < cost) return true;
    return false;
  };
  const queue = new Queue();
  /** 着いた組と、降りて歩く分まで入れた重さ */
  let arrived: { id: number; cost: number } | undefined;
  const visit = (cost: number, node: number, count: number, from: number) => {
    // 同じ重さの組を何度も入れないよう、計算の誤差のぶんだけ厳しく比べる
    if (beaten(node, count, cost + 1e-9)) return;
    const total = cost + left(node, count);
    if (arrived && total >= arrived.cost) return;
    const id = nodes.push(node) - 1;
    counts.push(count);
    costs.push(cost);
    froms.push(from);
    older.push(newest[node]!);
    newest[node] = id;
    queue.push(total, id);
  };
  for (const [node, walk] of boarding) visit(walk, node, passed(node, 0), -1);
  while (queue.size) {
    const id = queue.pop();
    const [node, count, cost] = [nodes[id]!, counts[id]!, costs[id]!];
    if (arrived && cost + left(node, count) >= arrived.cost) break;
    if (beaten(node, count, cost)) continue;
    if (count === points.length) {
      const total = cost + (leaving.get(node) ?? Infinity);
      if (total < (arrived?.cost ?? Infinity)) arrived = { id, cost: total };
    } else visit(cost + distance(at[node]!, points[count]!) * miss, node, passed(node, count + 1), id);
    network.each(node, (to, length, beside) => {
      let next = count;
      while (beside?.includes(next)) next++;
      visit(cost + length, to, next, id);
    });
  }
  if (!arrived) return undefined;
  const path: Position[] = [];
  for (let id = arrived.id; id >= 0; id = froms[id]!) path.push(at[nodes[id]!]!);
  return path.reverse();
}
