// 記録の滞在と移動を、つじつまの合う移動の並びにする。地図は使わない。
//
// 移動の始点と終点は、途中の短い区間のものだったり、抜けた移動を飛び越えていたりする。一方で、位置の点は実際の動きを
// 表している。そこで、点を順にたどり、その手段では動けない飛びがあれば、記録に抜けた移動があるとみなして補う。
import { distance, later, minutes, type Fix, type Mode, type Position } from './geo';
import type { Records, Stay, Trip } from './trip';

/** 移動の端。滞在していれば、その記録。at は実際にいた所で、滞在の場所（施設を代表する点）とは離れていることがある */
export interface End {
  at: Position;
  stay?: Stay;
}
export interface Move {
  start: string;
  end: string;
  mode: Mode;
  /** 記録にある手段。推測したバスなどで、場所の名前を決めないように残す */
  recorded: Mode;
  /** 記録にある手段の名前。補った移動にはない */
  kind?: string;
  km: number;
  from: End;
  to: End;
  /** 途中の位置 */
  points: Fix[];
  /** 手段が記録からは決まらない。guessed は、時刻も見当のもの */
  unsure?: 'recorded' | 'guessed';
  /** 元の移動の始まり。車を戻したかを調べるときに使う */
  source?: string;
  notes: string[];
  /** 確かめること */
  doubts: string[];
}

/** これより速い点は、測位が飛んだものか、別の移動とみなす（km/h） */
export const MAX_SPEED: Record<Mode, number> = { walk: 12, bike: 45, bus: 120, car: 120, taxi: 120, ship: 80, train: 330, plane: 1000 };
/** 飛行機なら、離着陸を含めてもこれより速い（km/h） */
const FLYING = 150;
/** 徒歩なら、これより遅い（km/h） */
const WALKING = 8;
/** 自転車なら、ならした速さはこれより遅い（km/h） */
export const CYCLING = 30;
/** 徒歩のふつうの速さ（km/h） */
const PACE = 4.5;
/** 同じ列車の途中の停車とみなす時間（分） */
const PAUSE = 15;
/** 記録が抜けていると分かる、離れた距離（km）。これより近ければ、測位の誤差か、場所の中の移動 */
const LOST = 1;
/** いた所が、滞在の場所からこれより離れていれば、広い施設を代表する点とみなす（km） */
const VENUE = 0.25;
/** 点が、これより長い間なければ、途切れている（分） */
const SILENCE = 10;
/** 道のりのこの割合より多くを速すぎる速さで動いていれば、手段の記録が違うとみなす */
const RUSHING = 0.3;
/** 点の途切れがこれより長ければ、手段の記録を確かめる（km） */
const SILENT = 100;
/** 移動の境目の位置として使える点の、時刻の差（分） */
const SOON = 3;
/** 乗り場まで行かないと乗れないもの。ここまで離れていれば、乗り場までの移動が抜けている（km） */
const BOARDED: Partial<Record<Mode, number>> = { plane: 3, train: 1.5 };
/** 記録に手段がない */
const UNKNOWN = 'UNKNOWN_ACTIVITY_TYPE';
const VEHICLES = new Set<Mode>(['car', 'bus', 'train', 'taxi']);

const hours = (from: string, to: string) => Math.max(minutes(from, to), 1) / 60;
/** 点を結んだ長さ（km） */
const traced = ({ from, points, to }: Pick<Move, 'from' | 'points' | 'to'>) => {
  let [last, sum] = [from.at, 0];
  for (const at of [...points.map((point) => point.at), to.at]) {
    sum += distance(last, at);
    last = at;
  }
  return sum;
};
/** ならした速さ（km/h） */
export const speedOf = ({ km, start, end }: Pick<Move, 'km' | 'start' | 'end'>) => km / hours(start, end);
/** 記録のない移動にかかる時間の見当（分）。近くは街の中の乗り物、遠くは特急や飛行機とみる */
const usually = (km: number) => 10 + (km < SILENT ? km / 45 : SILENT / 45 + (km - SILENT) / 250) * 60;

/** 出発から順に、速すぎる点を除く */
export function passed({ mode, start, points }: Pick<Move, 'mode' | 'start' | 'points'>, from: Position, to: Position): Position[] {
  // 飛行機は途中の記録がほとんどなく、船は沖の点が陸の電波塔の位置に飛ぶので、両端だけを通る所とする
  if (mode === 'plane' || mode === 'ship') return [from, to];
  const via = [from];
  let last = start;
  for (const { time, at } of points) {
    if (distance(via.at(-1)!, at) > hours(last, time) * MAX_SPEED[mode]) continue;
    if (String(at) !== String(via.at(-1))) via.push(at);
    last = time;
  }
  return [...via, to];
}

const between = (track: Fix[], start: string, end: string) => track.filter(({ time }) => minutes(start, time) > 0 && minutes(time, end) > 0);

/** 記録のない移動を補う。at のころに、from から to へ動いた。前後の点から、出た時刻と着いた時刻を絞る */
function missing(from: End, to: End, [left, at, arrived]: [left: string, at: string, arrived: string], track: Fix[]): Move {
  const points = between(track, left, arrived);
  const leaves = points.findLast((point) => distance(point.at, from.at) < LOST)?.time ?? left;
  const arrives = points.find((point) => minutes(leaves, point.time) > 0 && distance(point.at, to.at) < LOST)?.time ?? arrived;
  const usual = usually(distance(from.at, to.at));
  // 間が長すぎるときは、記録が動いたとしている時刻のまわりにする
  const spare = minutes(leaves, arrives) - usual;
  const start = spare > 0 ? later(leaves, Math.max(0, Math.min(spare, minutes(leaves, at) - (minutes(at, arrives) < 1 ? usual : 0)))) : leaves;
  const end = spare > 0 ? later(start, usual) : arrives;
  return {
    start, end, mode: 'train', recorded: 'train', km: distance(from.at, to.at), from, to, unsure: 'guessed',
    points: between(points, start, end),
    notes: ['記録が抜けていたので補った'],
    doubts: ['記録が抜けている間の移動。時刻と手段は見当'],
  };
}

/** a から b へは、その速さ（km/h）では動けない */
const tooFast = (a: Fix, b: Fix, limit: number) => distance(a.at, b.at) > Math.max(LOST, hours(a.time, b.time) * limit);
/** a から b への間に、記録に抜けた移動があるか。続けて点があるのに速すぎるだけなら、抜けたのではなく、手段の記録が違う */
const lost = (a: Fix, b: Fix, limit: number) => tooFast(a, b, limit) && (minutes(a.time, b.time) > SILENCE || tooFast(a, b, MAX_SPEED.plane));
/** 点の並びのうち、途切れずに速すぎる速さで動いている割合 */
function rushing(fixes: Fix[], limit: number) {
  let [all, fast] = [0, 0];
  for (let i = 1; i < fixes.length; i++) {
    const [a, b] = [fixes[i - 1]!, fixes[i]!];
    const km = distance(a.at, b.at);
    all += km;
    if (tooFast(a, b, limit) && !lost(a, b, limit)) fast += km;
  }
  return fast / (all || 1);
}

/** 1つの移動の記録を、その手段で動いた部分と、抜けている部分に分ける */
function split(trip: Trip, from: End, to: End, track: Fix[], [left, arrived]: [string, string]): Move[] {
  const { start, end, mode } = trip;
  let points = between(track, start, end);
  // 1点だけ飛んで戻るのは、測位の誤り
  const whole: Fix[] = [{ time: start, at: from.at }, ...points, { time: end, at: to.at }];
  // 船と飛行機の途中の点は当てにならず、手段の分からない移動は速さを比べられない
  const limit = mode === 'plane' || mode === 'ship' ? Infinity : trip.kind === UNKNOWN ? MAX_SPEED.train : MAX_SPEED[mode];
  points = points.filter((point, i) => !(lost(whole[i]!, point, limit) && lost(point, whole[i + 2]!, limit) && !lost(whole[i]!, whole[i + 2]!, limit)));

  // 記録の始点や終点が、前後にいた所とも途中の点とも離れていれば、その間の移動が抜けている。
  // 車などは、始点と終点が途中の所になっていることがあるので、点の飛びだけで見る
  const reach = BOARDED[mode] ?? (mode === 'walk' ? LOST : Infinity);
  const apart = (place: Position, edge: Position) => distance(place, edge) > reach && !points.some(({ at }) => distance(at, place) < reach);
  /** 乗り場までは、その場所までにかかる時間。歩きは、記録の距離を歩く時間だけを残す */
  const spent = (km: number, edge: Position) => {
    if (!(mode in BOARDED)) return Math.max(0, minutes(start, end) - (trip.km / PACE) * 60);
    return points.some(({ at }) => distance(at, edge) < reach) ? 0 : Math.min(usually(km), minutes(start, end) / 3);
  };
  const moved = mode in BOARDED ? distance(trip.from, trip.to) > reach : points.every(({ at }) => distance(at, trip.from) > LOST);
  const first = from.stay && moved && apart(from.at, trip.from) ? { time: later(start, spent(distance(from.at, trip.from), trip.from)), at: trip.from } : undefined;
  const final = to.stay && !first && apart(to.at, trip.to) && distance(from.at, trip.to) < distance(from.at, to.at) ? { time: mode in BOARDED ? later(end, -spent(distance(trip.to, to.at), trip.to)) : end, at: trip.to } : undefined;
  const fixes = [{ time: start, at: from.at }, ...points, ...[first, final].filter((fix) => fix !== undefined)].sort((a, b) => minutes(b.time, a.time));
  fixes.push({ time: end, at: to.at });

  // 速すぎる乗り物に乗っている間の途切れ（トンネルなど）は、抜けではない
  const riding = rushing(fixes, limit) > RUSHING;
  const moves: Move[] = [];
  const all = traced({ from, points, to });
  const add = (part: Fix[], here: End, there: End) => {
    const move: Move = { start: part[0]!.time, end: part.at(-1)!.time, mode, recorded: mode, kind: trip.kind, km: trip.km, from: here, to: there, points: part.slice(1, -1), source: start, notes: [], doubts: [] };
    if (part.length < fixes.length) {
      // 分けた切れ端は、動いていなければ要らない
      if ((move.km = traced(move)) < LOST / 2 && all > LOST) return false;
    }
    moves.push(move);
    return true;
  };
  let [begun, here] = [0, from];
  for (let i = 1; i < fixes.length; i++) {
    const [a, b] = [fixes[i - 1]!, fixes[i]!];
    const parting = (b === first || a === final) && distance(a.at, b.at) > LOST;
    if (!parting && (riding || !lost(a, b, limit))) continue;
    const there: End = i === 1 ? here : { at: a.at };
    const next: End = i === fixes.length - 1 ? to : { at: b.at };
    const parted = i > 1 && add(fixes.slice(begun, i), here, there);
    // 一瞬で飛んでいるときは、前後の滞在の時刻が違う
    const instant = distance(a.at, b.at) > hours(a.time, b.time) * MAX_SPEED.train;
    moves.push(missing(parted || i === 1 ? there : here, next, [instant && begun === 0 && !parted ? left : a.time, a.time, instant && next === to ? arrived : b.time], track));
    [begun, here] = [i, next];
  }
  // 最後の飛びの後が短ければ、着いた所までを、飛びに含める
  if (begun < fixes.length - 1 && !add(fixes.slice(begun), here, to) && moves.length) moves.at(-1)!.to = to;
  return moves;
}

/** 記録の手段が、速さとつじつまが合わなければ直す */
function fixMode(move: Move) {
  const speed = speedOf(move);
  if (move.mode === 'plane' && speed < FLYING) {
    move.mode = move.recorded = 'ship';
    move.notes.push('記録では飛行機。速さから船にした');
  } else if (move.mode === 'walk' && speed > WALKING && speed < CYCLING) {
    move.mode = move.recorded = 'bike';
    move.notes.push('記録では徒歩。速さから自転車にした');
  } else if (speed > MAX_SPEED[move.mode]) move.unsure ??= 'recorded';
  if (move.kind === UNKNOWN) move.unsure ??= 'recorded';
}

/** 続けて動いているのに、乗り物の前後だけ徒歩になっている所を、その乗り物に含める */
function absorb(moves: Move[]): Move[] {
  const kept: Move[] = [];
  /** 歩いていたはずなのに速すぎる */
  const riding = (move: Move) => !move.unsure && move.mode === 'walk' && move.km > LOST && speedOf(move) > MAX_SPEED.walk;
  const touching = (a: Move, b: Move) => !a.to.stay && !b.from.stay && minutes(a.end, b.start) < 1;
  const merge = (a: Move, b: Move, main: Move): Move => ({
    ...main, start: a.start, end: b.end, from: a.from, to: b.to, km: a.km + b.km, points: [...a.points, { time: a.end, at: a.to.at }, ...b.points],
    notes: [...new Set([...a.notes, ...b.notes, '乗ったまま徒歩と記録された所を、つないだ'])], doubts: [...new Set([...a.doubts, ...b.doubts])],
  });
  for (const move of moves) {
    const before = kept.at(-1);
    if (before && touching(before, move) && ((riding(before) && VEHICLES.has(move.mode)) || (riding(move) && VEHICLES.has(before.mode)))) kept[kept.length - 1] = merge(before, move, riding(before) ? move : before);
    else kept.push(move);
  }
  return kept;
}

/** 途中の停車で分かれた列車を、1本につなぐ */
export function joinTrains(moves: Move[]): Move[] {
  const joined: Move[] = [];
  for (const move of moves) {
    const before = joined.at(-1);
    const pause = before ? minutes(before.end, move.start) : 0;
    // 出発した所から離れ続けていなければ、折り返したか、乗り換えている
    const onward = before && distance(before.from.at, move.to.at) > Math.max(distance(before.from.at, before.to.at), distance(move.from.at, move.to.at));
    // 記録の抜けた分を補った列車は、乗り換えの記録がないので、隣の列車の続きとみる
    const same = before && ((move.kind === before.kind && pause > 0 && pause < PAUSE) || (pause < 1 && !before.to.stay && [before, move].some(({ unsure }) => unsure === 'guessed')));
    if (before?.mode === 'train' && move.mode === 'train' && same && onward) {
      Object.assign(before, { end: move.end, to: move.to, km: before.km + move.km, points: [...before.points, { time: before.end, at: before.to.at }, ...move.points], notes: [...before.notes, ...move.notes, '分かれていた記録を、1本の列車としてつないだ'], doubts: [...before.doubts, ...move.doubts] });
    } else joined.push({ ...move });
  }
  return joined;
}

/**
 * 滞在のとき、実際にいた所。滞在の場所は、施設を代表する点のことがあり、空港のように広いと、いた所から離れている。そのときの点がどれも離れていれば、点のほうを使う。
 * 点が1つだけなら飛んだのかもしれないので、前後の移動の端もそこにあるときだけ
 */
function standing(stay: Stay, edges: Position[], track: Fix[]): Position {
  // 終わる間際の点は、もう次の所のことがある
  const fixes = between(track, stay.start, later(stay.end, -SOON));
  if (!fixes.length || fixes.some(({ at }) => distance(at, stay.at) < VENUE)) return stay.at;
  // 一番ほかの点に近い点
  const spread = (at: Position) => fixes.reduce((sum, fix) => sum + distance(at, fix.at), 0);
  const { at } = fixes.reduce((best, fix) => (spread(fix.at) < spread(best.at) ? fix : best));
  const agreed = [...fixes.map((fix) => fix.at), ...edges].filter((p) => distance(p, at) < VENUE).length;
  return agreed > 1 ? at : stay.at;
}

export function movesOf({ stays, trips, track }: Pick<Records, 'stays' | 'trips' | 'track'>): Move[] {
  const byTime = <T extends { start: string }>(items: T[]) => items.toSorted((a, b) => minutes(b.start, a.start));
  const fixes = track.toSorted((a, b) => minutes(b.time, a.time));
  const rides = byTime(trips);
  const rests = byTime(stays).map((stay): Required<End> => ({ stay, at: standing(stay, [rides.findLast(({ end }) => minutes(end, stay.start) >= 0)?.to, rides.find(({ start }) => minutes(stay.end, start) >= 0)?.from].filter((edge) => edge !== undefined), fixes) }));

  const moves: Move[] = [];
  let next = 0;
  /** 前の移動が終わった所 */
  let here: End | undefined;
  for (const [i, trip] of rides.entries()) {
    const [before, after] = [rides[i - 1], rides[i + 1]];
    // この移動の前と後の滞在
    while (next < rests.length && minutes(rests[next]!.stay.end, trip.start) >= 0) next++;
    const previous = rests.slice(0, next).filter(({ stay }) => !before || minutes(before.end, stay.start) >= 0);
    const following = rests.slice(next).filter(({ stay }) => minutes(trip.end, stay.start) >= 0 && (!after || minutes(stay.end, after.start) >= 0));

    // 滞在が続いていて、離れていれば、その間の移動が抜けている
    const [first, ...others] = before ? previous : previous.slice(-1);
    let from: End = first ?? (here ?? { at: trip.from });
    for (const to of others) {
      if (distance(from.at, to.at) > LOST) {
        moves.push(missing(from, to, [from.stay!.start, to.stay.start, to.stay.end], fixes));
        from = to;
      }
    }
    // 続けて次の移動が始まるときは、前の終わりより次の始まりのほうが正しい（長い移動は終わりが切れやすい）。どちらも途中の所のことがあるので、点と離れていれば点を信じる
    const recorded = after && minutes(trip.end, after.start) === 0 ? after.from : trip.to;
    const seen = fixes.filter(({ time }) => Math.abs(minutes(time, trip.end)) <= SOON).sort((a, b) => Math.abs(minutes(a.time, trip.end)) - Math.abs(minutes(b.time, trip.end)))[0]?.at;
    const to: End = following[0] ?? { at: seen && distance(seen, recorded) > LOST ? seen : recorded };
    moves.push(...split(trip, from, to, fixes, [from.stay?.start ?? trip.start, to.stay?.end ?? trip.end]));
    here = to.stay || (after && minutes(trip.end, after.start) < 1) ? to : undefined;
  }
  for (const move of moves) {
    // 記録の距離は、始点と終点の間だけのことがある
    const length = traced(move);
    if (move.mode !== 'plane' && move.mode !== 'ship' && length > move.km * 1.2 + LOST) move.km = length;
  }
  const result = absorb(moves);
  for (const move of result) {
    if (!move.unsure) fixMode(move);
    const via = [move.from.at, ...move.points.map(({ at }) => at), move.to.at];
    if ((move.mode === 'car' || move.mode === 'bus') && via.some((at, i) => i > 0 && distance(via[i - 1]!, at) > SILENT)) move.unsure ??= 'recorded';
  }
  return result;
}
