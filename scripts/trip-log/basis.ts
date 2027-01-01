// 引いた線の、どこまでが記録に裏付けられているか。推測を、確かな線と同じに見せないために使う
import type { Atlas } from './atlas';
import { distance, type Position } from './geo';
import { draw, lengthOf, toLine, type Drawn, type Move } from './route';

/** record: 記録の点に沿っている。guess: 点はないが、ほかに通りそうな道がないか、途切れが短い。unknown: どこを通ったか分からない */
export type Basis = 'record' | 'guess' | 'unknown';
export interface Part {
  basis: Basis;
  /** unknown は、道をたどらず、前後の点を直線で結ぶ */
  path: Position[];
}

/**
 * 点と点の間の道のりが、ここまでなら記録に沿っているとみなす（km）。straight は、ほぼまっすぐで、ほかの道を通りにくいとき。
 * 点の細かい記録から間の点を抜いて引き直し、2割以上ちがう道になる割合が、2割までに収まる長さにした。列車は線路が限られ、20km あいても外れなかった
 */
const ROAD = { any: 0.6, straight: 1.2 };
const RAIL = { any: 20, straight: 20 };
/** 道のりが直線のこの倍までなら、ほぼまっすぐ */
const STRAIGHT = 1.15;
/** 線からこれより離れた点は、その線の裏付けにならない（km） */
const BESIDE = 0.2;
/** 選んだ道を通りにくくしても、この割合より多くが同じ道なら、ほかに通りそうな道がない */
const ONLY = 0.8;
/** ほかの道がありえても、途切れの道のりがこれより短ければ、選んだ道を推測として見せる（km）。外れても近くの道なので、あとから直せるよう doubtful で知らせる */
const SHORT = 2;
/** 線どうしがこれより近ければ、同じ道とみなす（km） */
const SAME_ROAD = 0.05;
/** 道のりのこの割合より多くが分からなければ、全部を分からないとする。細切れの線は読めない */
const MOSTLY = 0.8;
/** 同じくらい近ければ、先に通る所とみなす（km）。行って戻る道で、帰りの所に飛ばないように */
const SAME = 0.03;

/** 線の上の位置。i 番目の点から、次の点へ t の割合 */
interface Spot {
  i: number;
  t: number;
  at: Position;
  /** 出発地からの道のり（km） */
  along: number;
}

/** 記録の点が、線のどこにあたるか。通った順に並ぶ */
function spotsOf(path: Position[], points: Position[]): { spot: Spot; point: Position }[] {
  const along = [0];
  for (let i = 1; i < path.length; i++) along.push(along[i - 1]! + distance(path[i - 1]!, path[i]!));
  const start: Spot = { i: 0, t: 0, at: path[0]!, along: 0 };
  const goal: Spot = { i: path.length - 2, t: 1, at: path.at(-1)!, along: along.at(-1)! };
  const found = [{ spot: start, point: path[0]! }];
  for (const point of points) {
    const last = found.at(-1)!.spot;
    let best: { spot: Spot; off: number } | undefined;
    for (let i = last.i; i < path.length - 1; i++) {
      const [a, b] = [path[i]!, path[i + 1]!];
      const right = Math.cos((a[1] * Math.PI) / 180);
      const [dx, dy] = [(b[0] - a[0]) * right, b[1] - a[1]];
      const nearest = ((point[0] - a[0]) * right * dx + (point[1] - a[1]) * dy) / (dx * dx + dy * dy || 1);
      const t = Math.min(1, Math.max(i === last.i ? last.t : 0, nearest));
      const at: Position = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const off = distance(point, at);
      if (off < BESIDE && off < (best?.off ?? Infinity) - SAME) best = { spot: { i, t, at, along: along[i]! + distance(a, at) }, off };
    }
    if (best) found.push({ spot: best.spot, point });
  }
  return [...found, { spot: goal, point: path.at(-1)! }];
}

/** path のうち、other と同じ道の割合 */
function shared(path: Position[], other: Position[]) {
  let [all, same] = [0, 0];
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1]!, path[i]!];
    const length = distance(a, b);
    const steps = Math.max(1, Math.ceil(length / SAME_ROAD));
    for (let step = 0; step < steps; step++) {
      const t = (step + 0.5) / steps;
      all += length / steps;
      if (toLine([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], other) < SAME_ROAD) same += length / steps;
    }
  }
  return all ? same / all : 1;
}

/** 続く同じ種類をつなぎ、同じ点の繰り返しを除く */
function joined(parts: Part[]): Part[] {
  const all: Part[] = [];
  for (const { basis, path } of parts) {
    const before = all.at(-1);
    if (before?.basis === basis) before.path.push(...path.slice(1));
    else all.push({ basis, path: [...path] });
  }
  return all.map(({ basis, path }) => ({ basis, path: path.map((p) => p.map((n) => Number(n.toFixed(5))) as Position).filter((p, i, points) => i === 0 || i === points.length - 1 || String(p) !== String(points[i - 1])) }));
}

/** 線を引き、どこまで言い切れるかで分ける。supposed は、移動そのものが見当で、確かとはみなせないとき。doubtful は、推測のうち、別の道かもしれない所の道のり（km） */
export async function drawParts(move: Move, atlas: Atlas, supposed = false): Promise<{ drawn?: Drawn; path: Position[]; parts: Part[]; doubtful: number }> {
  const { mode, via } = move;
  const drawn = await draw(move, atlas);
  if (!drawn || drawn.most === 'unknown') return { drawn, path: drawn?.path ?? via, parts: [{ basis: 'unknown', path: via }], doubtful: 0 };
  const { path } = drawn;
  const sure = supposed ? 'guess' : drawn.most;
  if (mode === 'plane' || mode === 'ship') return { drawn, path, parts: [{ basis: sure, path }], doubtful: 0 };

  const limit = mode === 'train' ? RAIL : ROAD;
  const spots = spotsOf(path, via.slice(1, -1));
  let other: Position[] | undefined;
  const parts: Part[] = [];
  let doubtful = 0;
  for (let n = 1; n < spots.length; n++) {
    const [a, b] = [spots[n - 1]!.spot, spots[n]!.spot];
    const length = b.along - a.along;
    const piece = [a.at, ...path.slice(a.i + 1, b.i + 1), b.at];
    let basis: Basis = sure;
    if (length > limit[length <= distance(a.at, b.at) * STRAIGHT ? 'straight' : 'any']) {
      // 線路は、両端が決まれば、ほかの道がほとんどない
      if (mode !== 'train') other ??= (await draw({ ...move, avoid: path }, atlas))?.path ?? path;
      const only = !other || shared(piece, other) > ONLY;
      basis = only || length < SHORT ? 'guess' : 'unknown';
      if (!only && basis === 'guess') doubtful += length;
    }
    parts.push({ basis, path: basis === 'unknown' ? [a.at, b.at] : piece });
  }
  const unclear = parts.reduce((sum, part) => sum + (part.basis === 'unknown' ? lengthOf(part.path) : 0), 0);
  const all = parts.reduce((sum, part) => sum + lengthOf(part.path), 0);
  return { drawn, path, parts: unclear > all * MOSTLY ? [{ basis: 'unknown', path: spots.map(({ spot }) => spot.at) }] : joined(parts), doubtful };
}

/** 分からない所の長さ（km）。直線で測る */
export const unknownOf = (parts: Part[]) => parts.reduce((sum, { basis, path }) => sum + (basis === 'unknown' ? lengthOf(path) : 0), 0);
