// 引いた線の、どこまでが記録に裏付けられているか。推測を、確かな線と同じに見せないために使う
import { distance, type Mode, type Position } from './geo';

/** record: 記録の点に沿っている。guess: 道や線路をたどった推測。unknown: どこを通ったか分からない */
export type Basis = 'record' | 'guess' | 'unknown';
export interface Part {
  basis: Basis;
  /** unknown は、道をたどらず、前後の点を直線で結ぶ */
  path: Position[];
}

/** 点と点の間の道のりが、ここまでならその種類とみなす（km）。straight は、ほぼまっすぐで、ほかの道を通りにくいとき */
type Limit = { any: number; straight: number };
/**
 * 点の細かい記録から、間の点を抜いて引き直し、2割以上ちがう道になった割合で決めた。record は2割まで、guess は3割まで。
 * 徒歩は 0.5km を超えると半分が外れるので、推測もしない。列車は線路が限られ、20km あいても外れなかった
 */
const ON_FOOT: Record<'record' | 'guess', Limit> = { record: { any: 0.6, straight: 1.2 }, guess: { any: 0.6, straight: 1.2 } };
const DRIVEN: typeof ON_FOOT = { record: { any: 0.6, straight: 1.2 }, guess: { any: 2.5, straight: 4.5 } };
const RAIL: typeof ON_FOOT = { record: { any: 20, straight: 20 }, guess: { any: Infinity, straight: Infinity } };
const LIMITS: Record<Mode, typeof ON_FOOT | undefined> = { walk: ON_FOOT, bike: ON_FOOT, car: DRIVEN, taxi: DRIVEN, bus: DRIVEN, train: RAIL, plane: undefined, ship: undefined };
/** 道のりが直線のこの倍までなら、ほぼまっすぐ */
const STRAIGHT = 1.15;
/** 線からこれより離れた点は、その線の裏付けにならない（km） */
const BESIDE = 0.2;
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

const order: Basis[] = ['record', 'guess', 'unknown'];
/** most は、これより確かとはみなさない種類 */
export function partsOf(mode: Mode, path: Position[], via: Position[], most: Basis): Part[] {
  const limits = LIMITS[mode];
  if (!limits || most === 'unknown') return [{ basis: most, path: most === 'unknown' ? via : path }];
  const spots = spotsOf(path, via.slice(1, -1));
  const parts: Part[] = [];
  for (let n = 1; n < spots.length; n++) {
    const [a, b] = [spots[n - 1]!.spot, spots[n]!.spot];
    const length = b.along - a.along;
    const kind = length <= distance(a.at, b.at) * STRAIGHT ? 'straight' : 'any';
    const fits = length <= limits.record[kind] ? 'record' : length <= limits.guess[kind] ? 'guess' : 'unknown';
    const basis = order[Math.max(order.indexOf(fits), order.indexOf(most))]!;
    const piece = basis === 'unknown' ? [a.at, b.at] : [a.at, ...path.slice(a.i + 1, b.i + 1), b.at];
    const before = parts.at(-1);
    if (before?.basis === basis) before.path.push(...piece.slice(1));
    else parts.push({ basis, path: piece });
  }
  return parts.map(({ basis, path }) => ({ basis, path: path.filter((p, i) => i === 0 || i === path.length - 1 || String(p) !== String(path[i - 1])).map((p) => p.map((n) => Number(n.toFixed(5))) as Position) }));
}
