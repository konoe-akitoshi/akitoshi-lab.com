// 平面をマス目に分け、近くにあるものだけをすぐに取り出す。街の道は何万本もあり、全部を比べると終わらない
export type Point = [x: number, y: number];
/** 2つの角で表す四角。角の順は問わない */
export type Box = [a: Point, b: Point];

export const overlaps = ([a, b]: Box, [c, d]: Box) =>
  Math.max(a[0], b[0]) >= Math.min(c[0], d[0]) && Math.max(c[0], d[0]) >= Math.min(a[0], b[0]) && Math.max(a[1], b[1]) >= Math.min(c[1], d[1]) && Math.max(c[1], d[1]) >= Math.min(a[1], b[1]);

export class Grid<T> {
  #size: number;
  #cells = new Map<number, { box: Box; item: T }[]>();
  /** size はマス目の1辺。探す広さと同じくらいにすると速い */
  constructor(size: number) {
    this.#size = size;
  }
  /** マス目の番号。縦に並べたときに重ならない、十分に大きな数で横の番号をずらす */
  #key(x: number, y: number) {
    return x * 2 ** 26 + y;
  }
  /** 四角がかかるマスを順に見る。visit が true を返したら、そこでやめる */
  #each([a, b]: Box, visit: (key: number) => boolean | void) {
    const cell = (n: number) => Math.floor(n / this.#size);
    const [right, bottom] = [cell(Math.max(a[0], b[0])), cell(Math.max(a[1], b[1]))];
    for (let x = cell(Math.min(a[0], b[0])); x <= right; x++) for (let y = cell(Math.min(a[1], b[1])); y <= bottom; y++) if (visit(this.#key(x, y))) return;
  }
  add(box: Box, item: T) {
    this.#each(box, (key) => {
      const cell = this.#cells.get(key);
      if (cell) cell.push({ box, item });
      else this.#cells.set(key, [{ box, item }]);
    });
  }
  /** 四角に重なるもの */
  within(box: Box): Set<T> {
    const found = new Set<T>();
    this.#each(box, (key) => {
      const cell = this.#cells.get(key);
      if (cell) for (const { box: other, item } of cell) if (overlaps(box, other)) found.add(item);
    });
    return found;
  }
  /** 四角に重なるものがあるか */
  touches(box: Box): boolean {
    let found = false;
    this.#each(box, (key) => (found = this.#cells.get(key)?.some(({ box: other }) => overlaps(box, other)) ?? false));
    return found;
  }
  /** 点から margin までの四角に重なるもの */
  near([x, y]: Point, margin: number) {
    return this.within([[x - margin, y - margin], [x + margin, y + margin]]);
  }
  /** 四角が重なる組。1組は1度だけ */
  *pairs(): Generator<[T, T]> {
    for (const [key, cell] of this.#cells) for (let i = 1; i < cell.length; i++) for (let j = 0; j < i; j++) {
      const [p, q] = [cell[i]!, cell[j]!];
      if (!overlaps(p.box, q.box)) continue;
      // 同じ組が、いくつかのマスに入っていることがある。重なりの左上の角があるマスでだけ数える
      const corner = ([0, 1] as const).map((axis) => Math.floor(Math.max(Math.min(p.box[0][axis], p.box[1][axis]), Math.min(q.box[0][axis], q.box[1][axis])) / this.#size)) as Point;
      if (this.#key(...corner) === key) yield [p.item, q.item];
    }
  }
}
