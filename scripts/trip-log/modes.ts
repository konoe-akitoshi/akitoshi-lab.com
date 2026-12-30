// 記録だけでは決まらない移動の手段を、地図で決める
import { away, isBoarding, TERMINALS, type Atlas } from './atlas';
import { distance, minutes, type Mode, type Position } from './geo';
import { joinTrains, passed, type Move } from './moves';
import { draw, toLine } from './route';
import type { Trip } from './trip';

/** 道のりをならした速さの上限（km/h）。停車や渋滞があるので、一番速いときの速さよりずっと遅い */
const AVERAGE: Partial<Record<Mode, number>> = { train: 225, car: 100 };
/** 線の端が、着く所からこれより離れていれば、その手段では行けない（km） */
const REACHED = 1.5;
/** 空港から空港まで、これより遠ければ飛行機とみる（km） */
const FLIGHT = 100;
/** 飛行機のほかに行きようがないとみなす距離（km） */
const OVERSEAS = 150;
/** これより近ければ、歩いたとみる（km） */
const ON_FOOT = 1.5;
/** 線からの点の外れは、ここまで数える（km）。測位の飛びに引かれないように */
const STRAY = 3;
/** 車を停めた所と、次に乗った所がこれより近ければ、同じ車とみなす（km） */
const PARKED = 0.5;
/** 自宅からこれより近くで乗り降りしていれば、家の前まで来たとみなす（km） */
const DOOR = 0.15;
/** バス停や駅からこれより近くで乗り降りしていれば、バスかもしれない（km） */
const AT_STOP = 0.1;

/**
 * 自分で運転した移動の始まりの時刻。車は置き去りにできないので、停めた所からまた乗り、最初の所へ戻る。
 * 戻っていなければ、運転ではない。往復のバスは見分けられず、運転に入る
 */
function drivenOf(cars: Trip[]) {
  const driven = new Set<string>();
  for (const [first, { from }] of cars.entries()) {
    for (let last = first; last < cars.length; last++) {
      if (last > first && distance(cars[last - 1]!.to, cars[last]!.from) > PARKED) break;
      if (distance(from, cars[last]!.to) <= PARKED) for (const { start } of cars.slice(first, last + 1)) driven.add(start);
    }
  }
  return driven;
}

/** 手段の分からない移動の手段。実際に線を引いてみて、時間のうちに着けて、記録の点に一番近いものを選ぶ */
async function guess(move: Move, beside: (Mode | undefined)[], ends: [Position, Position], atlas: Atlas): Promise<Mode> {
  const straight = distance(...ends);
  const time = minutes(move.start, move.end) / 60;
  if (straight < ON_FOOT) return move.unsure === 'recorded' ? move.mode : 'walk';
  if (straight > FLIGHT) {
    const airports = (await atlas.spots(ends.map((at) => ({ at, modes: ['plane'] })))).filter(({ tags }) => TERMINALS.plane!(tags));
    const quiet = !move.points.some(({ at }) => ends.every((end) => distance(end, at) > straight / 5));
    if (quiet && ends.every((end) => airports.some((airport) => away(end, airport) < 3))) return 'plane';
  }
  const drawn = await Promise.all((['train', 'car'] as const).map(async (mode) => {
    const via = passed({ ...move, mode }, ...ends);
    const line = await draw({ mode, via, start: move.start, end: move.end }, atlas).catch(() => undefined);
    if (!line || line.km > time * AVERAGE[mode]! || [line.path[0]!, line.path.at(-1)!].some((p, i) => distance(p, ends[i]!) > REACHED)) return undefined;
    const points = move.points.map(({ at }) => Math.min(STRAY, toLine(at, line.path)));
    return { mode, off: points.reduce((sum, off) => sum + off, 0) / (points.length || 1) };
  }));
  const [train, car] = drawn;
  if (!train && !car) return straight > OVERSEAS ? 'plane' : 'car';
  if (!train || !car) return (train ?? car)!.mode;
  // 点からの外れに差がなければ、車で動いている途中なら車、ほかは列車
  if (Math.abs(train.off - car.off) > 0.05) return train.off < car.off ? 'train' : 'car';
  return move.kind === 'IN_PASSENGER_VEHICLE' || beside.includes('car') ? 'car' : 'train';
}

interface Around {
  /** バスかもしれない車の移動。期間の外も含めて古い順に */
  cars: Trip[];
  homes: Position[];
  /** 自宅なら、外へ伝えてよい位置に置き換える */
  outward: (p: Position) => Position;
}

export async function decideModes(moves: Move[], { cars, homes, outward }: Around, atlas: Atlas): Promise<Move[]> {
  const decided = await Promise.all(moves.map(async (move, i) => {
    if (!move.unsure) return move;
    const mode = await guess(move, [moves[i - 1]?.mode, moves[i + 1]?.mode], [outward(move.from.at), outward(move.to.at)], atlas);
    if (move.unsure === 'recorded' && mode !== move.mode) move.notes.push('記録の手段では速さが合わないので、地図から選び直した');
    return { ...move, mode, recorded: mode };
  }));

  const driven = drivenOf(cars);
  const riding = decided.filter((move) => move.mode === 'car' && move.kind === 'IN_PASSENGER_VEHICLE' && !driven.has(move.source!)
    // バスは家の前まで来ない
    && !homes.some((home) => Math.min(distance(home, move.from.at), distance(home, move.to.at)) < DOOR));
  const places = riding.flatMap(({ from, to }) => [from.at, to.at]);
  const stops = places.length ? (await atlas.spots(places.map((at) => ({ at, modes: ['bus', 'train', 'plane'] })))).filter(isBoarding) : [];
  for (const move of riding) {
    if (![move.from.at, move.to.at].every((at) => stops.some((stop) => away(at, stop) < AT_STOP))) continue;
    move.mode = 'bus';
    move.notes.push('記録では車。車を元の所へ戻しておらず、バス停のそばで乗り降りしているので、バスにした');
    move.doubts.push('車かもしれない');
  }
  return joinTrains(decided);
}
