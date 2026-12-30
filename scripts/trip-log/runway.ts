// 空港の近くで途切れた航跡を、滑走路までつなぐ。flight.ts と route.ts から使う。
//
// 低い所では電波が届かず、着陸の手前（離陸の直後）の航跡が残らないことが多い。途切れた位置と向き、飛行機が曲がれる半径、
// 滑走路の手前のまっすぐな区間が分かれば、間の道はほぼ1つに決まる。どの滑走路のどちら側かは、道の長さと、途切れた高さから選ぶ。
import type { Way } from './atlas';
import { distance, type Position } from './geo';

export interface Fix {
  /** UTC のミリ秒 */
  time: number;
  at: Position;
  /** フィート。地上にいるときは undefined */
  altitude?: number;
}
export interface Runway {
  ends: [Position, Position];
}

/** 空港のまわりの速さで、ふつうに傾けて曲がるときの半径（km） */
const TURN = 2.5;
/** 滑走路の手前（離陸なら先）で、まっすぐ飛ぶ距離（km）。着陸は長い */
const FINAL = 6;
const CLIMB = 2;
/** もっと遠くで滑走路の延長線に乗る飛び方も、比べる（倍） */
const FURTHER = [1, 1.6, 2.4];
/** 降りるときは、1km 進むごとに、だいたいこの高さ（フィート）を下げる */
export const GLIDE = 160;
/** 途切れた高さから見込んだ距離との食い違いを、道の長さに比べてどれだけ重く見るか */
const DOUBT = 0.5;
/** 向きを測るのに、これだけ離れた2点を使う（km） */
const APART = 0.8;
/** 滑走路の端までこれより近ければ、つなぐ必要がない（km） */
const TOUCHED = 1;

type Point = [x: number, y: number];
const CIRCLE = 2 * Math.PI;
const turn = (angle: number) => ((angle % CIRCLE) + CIRCLE) % CIRCLE;
const lengthOf = (path: Point[]) => path.reduce((sum, p, i) => (i ? sum + Math.hypot(p[0] - path[i - 1]![0], p[1] - path[i - 1]![1]) : 0), 0);

/** 決まった半径で曲がり、向きも合わせて着く、いちばん短い道（ドゥビンス曲線のうち、曲がる・直進・曲がる） */
function curve(from: Point, heading: number, to: Point, toHeading: number): Point[] | undefined {
  let best: { length: number; path: Point[] } | undefined;
  for (const u of [1, -1]) for (const v of [1, -1]) {
    const a: Point = [from[0] - u * TURN * Math.sin(heading), from[1] + u * TURN * Math.cos(heading)];
    const b: Point = [to[0] - v * TURN * Math.sin(toHeading), to[1] + v * TURN * Math.cos(toHeading)];
    const between = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (u !== v && between < 2 * TURN) continue;
    const straight = u === v ? between : Math.sqrt(between ** 2 - 4 * TURN ** 2);
    const course = Math.atan2(b[1] - a[1], b[0] - a[0]) + (u === v ? 0 : u * Math.atan2(2 * TURN, straight));
    const [first, second] = [turn(u * (course - heading)), turn(v * (toHeading - course))];
    const length = TURN * (first + second) + straight;
    if (best && best.length <= length) continue;
    const arc = (centre: Point, side: number, start: number, angle: number) => Array.from({ length: 13 }, (_, i): Point => {
      const now = start + (side * angle * i) / 12;
      return [centre[0] + side * TURN * Math.sin(now), centre[1] - side * TURN * Math.cos(now)];
    });
    best = { length, path: [...arc(a, u, heading, first), ...arc(b, v, course, second)] };
  }
  return best?.path;
}

/** 地図の滑走路を、1本ずつにまとめる。途中で分かれていることがあるので、同じ番号のものを1本にする */
export function runwaysOf(ways: Way[]): Runway[] {
  return Object.values(Object.groupBy(ways, ({ tags }) => tags.ref!)).map((parts = []) => {
    const points = parts.flatMap(({ geometry = [] }) => geometry.map(({ lon, lat }): Position => [lon, lat]));
    let ends: [Position, Position] = [points[0]!, points[0]!];
    for (const a of points) for (const b of points) if (distance(a, b) > distance(...ends)) ends = [a, b];
    return { ends };
  });
}

/** 途切れた所から滑走路までの道。fixes は途切れるまでの記録で、離陸のときは逆の順に渡す */
export function toRunway(fixes: Fix[], runways: Runway[], landing: boolean): Position[] {
  const last = fixes.at(-1)!;
  const flat = Math.cos((last.at[1] * Math.PI) / 180);
  const toPoint = (p: Position): Point => [(p[0] - last.at[0]) * flat * 111.2, (p[1] - last.at[1]) * 111.2];
  const toPosition = (p: Point): Position => [last.at[0] + p[0] / flat / 111.2, last.at[1] + p[1] / 111.2];
  const before = fixes.findLast(({ at }) => distance(at, last.at) >= APART);
  if (!before || runways.some(({ ends }) => ends.some((end) => distance(end, last.at) < TOUCHED))) return [];
  const [x, y] = toPoint(before.at);
  const heading = Math.atan2(-y, -x);
  const expected = landing ? (last.altitude ?? 0) / GLIDE : 0;
  const choices: { cost: number; path: Point[] }[] = [];
  const offer = (path: Point[], middle: Point, ease = 1) => {
    const length = lengthOf(path);
    choices.push({ cost: length * ease + DOUBT * Math.abs(length - expected), path: [...path, middle] });
  };
  for (const { ends } of runways) for (const [near, far] of [ends, ends.toReversed()].map((pair) => pair.map(toPoint) as [Point, Point])) {
    const course = Math.atan2(far[1] - near[1], far[0] - near[0]);
    const [cos, sin] = [Math.cos(course), Math.sin(course)];
    const middle: Point = [(near[0] + far[0]) / 2, (near[1] + far[1]) / 2];
    for (const times of FURTHER) {
      const final = (landing ? FINAL : CLIMB) * times;
      const path = curve([0, 0], heading, [near[0] - final * cos, near[1] - final * sin], course);
      if (path) offer([...path, near], middle);
    }
    // もう滑走路の延長線に乗っていれば、そのまま降りる
    const ahead = near[0] * cos + near[1] * sin;
    const aside = Math.abs(near[0] * sin - near[1] * cos);
    const askew = Math.abs(Math.atan2(Math.sin(heading - course), Math.cos(heading - course)));
    if (ahead > 0 && aside < ahead * 0.15 && askew < 0.35) offer([[0, 0], near], middle, 0.8);
  }
  return (choices.sort((a, b) => a.cost - b.cost)[0]?.path ?? []).map(toPosition);
}

/** 空港のまわりの滑走路を、地図から取る */
export type Runways = (airport: Position) => Promise<Way[]>;
/** 途切れた前後を、滑走路までつないだ線。滑走路が地図になければ、空港までまっすぐ結ぶ */
export async function fromRunwayToRunway(from: Position, fixes: Fix[], to: Position, runways: Runways): Promise<Position[]> {
  const [departed, landed] = (await Promise.all([from, to].map(runways))).map(runwaysOf) as [Runway[], Runway[]];
  return [from, ...toRunway(fixes.toReversed(), departed, false).reverse(), ...fixes.map(({ at }) => at), ...toRunway(fixes, landed, true), to];
}
