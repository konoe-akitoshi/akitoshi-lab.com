// 飛行機の「いつもの道」。その日の航跡がないときに、同じ区間を実際に飛んだ別の便を使う。
//
// 航跡の配布元はブラウザからの読み込みを許しておらず、1日分も大きいので、画面から使うときは、先に作っておいた一覧
// （scripts/flight-routes.ts）から選ぶ。
import type { Atlas } from './atlas';
import { distance, type Position } from './geo';
import { fromRunwayToRunway } from './runway';

/** 飛んだ日と、その日に便のあった空港の位置 */
export interface Airports {
  date: string;
  airports: Record<string, Position>;
}
/** 「出発-到着」ごとの便。heights は、記録の最初と最後の高さ（フィート） */
export type Routes = Record<string, { flight: string; compared: number; heights: [number, number]; path: Position[] }>;
/** 一覧。全部では大きいので、道は出発する空港の地域（空港の符号の頭文字）ごとに分けて読む */
export interface RouteBook {
  airports(): Promise<Airports>;
  routes(region: string): Promise<Routes>;
}
export const regionOf = (airport: string) => airport[0]!;

/** 移動の端から空港までの、許す距離（km）。広い空港でも、これより離れない */
const AIRPORT = 15;

/** 線を同じ数の点に分ける。便どうしを、進んだ割合の同じ所で比べるため */
function even(path: Position[], count = 100): Position[] {
  const along = [0];
  for (let i = 1; i < path.length; i++) along.push(along[i - 1]! + distance(path[i - 1]!, path[i]!));
  let i = 1;
  return Array.from({ length: count + 1 }, (_, n) => {
    const target = (along.at(-1)! * n) / count;
    while (i < path.length - 1 && along[i]! < target) i++;
    const [a, b] = [path[i - 1]!, path[i]!];
    const t = (target - along[i - 1]!) / (along[i]! - along[i - 1]! || 1);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  });
}

/**
 * ほかの便に一番近い1便。平均や中央値と違って実際に飛んだ線なので、道が分かれている区間でも、誰も飛んでいない所を通らない
 */
export function mostUsual<T>(flights: T[], pathOf: (flight: T) => Position[]): T | undefined {
  const lines = flights.map((flight) => even(pathOf(flight)));
  const apart = (a: Position[], b: Position[]) => a.reduce((sum, p, i) => sum + distance(p, b[i]!), 0);
  const costs = lines.map((line) => lines.reduce((sum, other) => sum + apart(line, other), 0));
  return flights[costs.indexOf(Math.min(...costs))];
}

/** 作っておいた一覧から選ぶ */
export const usualFrom = (book: RouteBook, runways: Atlas['runways']): Atlas['flights']['usual'] => async ({ from, to }) => {
  const { date, airports } = await book.airports();
  const nearest = (p: Position) => Object.entries(airports).map(([id, at]) => ({ id, far: distance(p, at) })).filter(({ far }) => far < AIRPORT).sort((a, b) => a.far - b.far)[0]?.id;
  const [departed, landed] = [nearest(from), nearest(to)];
  if (!departed || !landed) return undefined;
  const found = (await book.routes(regionOf(departed)))[`${departed}-${landed}`];
  if (!found) return undefined;
  const { flight, compared, heights, path } = found;
  const fixes = path.map((at, i) => ({ time: 0, at, altitude: i === 0 ? heights[0] : i === path.length - 1 ? heights[1] : undefined }));
  return { flight, date, compared, path: await fromRunwayToRunway(from, fixes, to, runways) };
};
