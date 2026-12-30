// 点と、点から点への向きのあるつながり。その上の、一番安い道の探し方は search.ts
import { distance, type Position } from './geo';

export class Network {
  readonly at: Position[] = [];
  #first: number[] = [];
  #next: number[] = [];
  #to: number[] = [];
  #cost: number[] = [];
  /** そのつながりのそばにある、記録の点の番号 */
  #beside: (number[] | undefined)[] = [];
  /** 向きを問わずにたどれる点の集まり。同じ集まりなら根が同じになる */
  #parent: number[] = [];

  add(p: Position) {
    this.#first.push(-1);
    this.#parent.push(this.at.length);
    return this.at.push(p) - 1;
  }
  link(a: number, b: number, cost: number, beside?: number[]) {
    this.#next.push(this.#first[a]!);
    this.#first[a] = this.#to.push(b) - 1;
    this.#cost.push(cost);
    this.#beside.push(beside);
    this.#parent[this.root(a)] = this.root(b);
  }
  each(node: number, visit: (to: number, cost: number, beside?: number[]) => void) {
    for (let i = this.#first[node]!; i >= 0; i = this.#next[i]!) visit(this.#to[i]!, this.#cost[i]!, this.#beside[i]);
  }
  /** その点が入っている集まりの代表 */
  root(node: number) {
    const parent = this.#parent;
    while (parent[node] !== node) node = parent[node] = parent[parent[node]!]!;
    return node;
  }

  /** 離れている集まりどうしを、gap（km）四方のマスごとに一番近い所でつなぐ。どこを使うかは、つないだ後の道のりで決まる */
  bridge(gap: number, costOf: (length: number) => number) {
    const { at } = this;
    const flat = Math.cos((Math.max(...[at[0], at.at(-1)].map((p) => Math.abs(p?.[1] ?? 0))) * Math.PI) / 180);
    const cellOf = ([lng, lat]: Position, size: number) => [Math.floor((lng * 111.2 * flat) / size), Math.floor((lat * 111.2) / size)] as const;
    // 並んだ線路の点を全部比べると終わらないので、集まりごとに、細かいマスの代表だけを比べる
    const near = new Map<string, { node: number; root: number }>();
    for (let node = 0; node < at.length; node++) {
      const root = this.root(node);
      const key = `${root}/${cellOf(at[node]!, gap / FINE)}`;
      if (!near.has(key)) near.set(key, { node, root });
    }
    const cells = new Map<string, { node: number; root: number }[]>();
    for (const item of near.values()) {
      const key = cellOf(at[item.node]!, gap).join();
      if (!cells.get(key)?.push(item)) cells.set(key, [item]);
    }
    const links: { from: number; to: number; length: number }[] = [];
    for (const inside of cells.values()) {
      const [x, y] = cellOf(at[inside[0]!.node]!, gap);
      const around = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].flatMap((dy) => cells.get([x + dx, y + dy].join()) ?? []));
      const closest = new Map<string, { from: number; to: number; length: number }>();
      for (const a of inside) for (const b of around) {
        if (a.root >= b.root) continue;
        const length = distance(at[a.node]!, at[b.node]!);
        const pair = `${a.root}/${b.root}`;
        if (length < (closest.get(pair)?.length ?? gap)) closest.set(pair, { from: a.node, to: b.node, length });
      }
      links.push(...closest.values());
    }
    for (const { from, to, length } of links) {
      this.link(from, to, costOf(length));
      this.link(to, from, costOf(length));
    }
  }
}
/** 比べる代表を選ぶマスの細かさ（gap の何分の1か） */
const FINE = 15;
