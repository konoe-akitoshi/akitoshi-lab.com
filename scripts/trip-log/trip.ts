// タイムラインの記録から、旅のログの移動を作る。人もAIも挟まず、同じ記録からはいつも同じ形になる。
// 記録だけでは決まらないこと（バスか車か、店の名前の決め手など）は、決めた値と一緒に「確かめること」として返す
import type { Atlas } from './atlas';
import { namePlaces, nearestStation, type Place, type Stop } from './places';
import { draw, type Drawn } from './route';
import { distance, minutes, round, type Fix, type Mode, type Position } from './geo';

/** 記録の形。アプリごとの違いは google.ts のような読み込みで吸収し、ここから先は同じにする */
export interface Stay {
  start: string;
  end: string;
  at: Position;
  /** 同じ場所なら同じ値 */
  id: string;
}
export interface Trip {
  start: string;
  end: string;
  mode: Mode;
  /** 記録にある手段の名前。乗り換えたかどうかを見分ける */
  kind: string;
  from: Position;
  to: Position;
  km: number;
}
export interface Records {
  stays: Stay[];
  trips: Trip[];
  /** バスかもしれない車の移動。旅の途中で切っても車を戻したか分かるよう、期間の外も含めて古い順に */
  cars: Trip[];
  track: Fix[];
  homes: Position[];
}

export interface Leg {
  from: string;
  to: string;
  /** 着いた場所の、ほかの候補。決め手が弱いときだけ入る */
  candidates?: string[];
  /** 時差の付いた現地の時刻 */
  start: string;
  end: string;
  mode: Mode;
  km: number;
  flight?: string;
  borrowed?: { flight: string; date: string };
  note?: string;
  via: Position[];
  track?: Fix[];
  path: Position[];
}
export interface Log {
  legs: Leg[];
  /** 記録だけでは決めきれず、あとで確かめること。leg は区間の番号 */
  checks: { leg?: number; what: string }[];
}

/** これより速い点は、測位が飛んだものとして捨てる（km/h） */
const MAX_SPEED: Record<Mode, number> = { walk: 12, bike: 45, bus: 120, car: 120, taxi: 120, ship: 80, train: 330, plane: 1000 };
/** 飛行機なら、離着陸を含めてもこれより速い（km/h） */
const FLYING = 150;
/** 徒歩なら、これより遅い（km/h） */
const WALKING = 8;
/** 自転車なら、ならした速さはこれより遅い（km/h） */
const CYCLING = 30;
/** 同じ列車の途中の停車とみなす時間（分） */
const PAUSE = 15;
/** 自宅からこの距離（km）までを、自宅とみなす */
const HOME_RADIUS = 0.5;
/** 車を停めた所と、次に乗った所がこれより近ければ、同じ車とみなす（km） */
const PARKED = 0.5;
/** 自宅からこれより近くで乗り降りしていれば、家の前まで来たとみなす（km） */
const DOOR = 0.15;
/** 線の長さと記録の距離がこの割合より違えば、どちらかが間違っている */
const DIFFERENT = 0.2;
/** 記録の点が、線からこれより離れていれば知らせる（km） */
const STRAY = 0.2;
const RIDDEN = '記録では車。車を元の所へ戻していないので、バスにした';
/** 名前の分からない場所 */
const UNKNOWN = '？';
/** 記録のない時間がこれより長ければ知らせる（分） */
const GAP = 10;

const clock = (time: string) => time.slice(11, 16);

interface Move extends Trip {
  points: Fix[];
  notes: string[];
}
/** 移動の境目 */
interface Edge extends Stop {
  home: boolean;
}

/** 途中の停車で分かれた列車を、1本につなぐ */
function joinTrains(trips: Trip[]): Move[] {
  const moves: Move[] = [];
  for (const trip of trips) {
    const before = moves.at(-1);
    const pause = before ? minutes(before.end, trip.start) : 0;
    // 出発した所から離れ続けていなければ、折り返したか、乗り換えている
    const onward = before && distance(before.from, trip.to) > Math.max(distance(before.from, before.to), distance(trip.from, trip.to));
    if (before?.mode === 'train' && trip.kind === before.kind && pause > 0 && pause < PAUSE && onward) {
      Object.assign(before, { end: trip.end, to: trip.to, km: before.km + trip.km, notes: ['途中の停車で分かれていた記録を、1本の列車としてつないだ'] });
    } else moves.push({ ...trip, points: [], notes: [] });
  }
  return moves;
}

/** ならした速さ（km/h） */
const speedOf = ({ km, start, end }: Pick<Trip, 'km' | 'start' | 'end'>) => km / Math.max(minutes(start, end) / 60, 1 / 3600);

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

/** 記録の手段が、速さとつじつまが合わなければ直す */
function fixMode(move: Move) {
  const speed = speedOf(move);
  if (move.mode === 'plane' && speed < FLYING) {
    move.mode = 'ship';
    move.notes.push('記録では飛行機。速さから船にした');
  } else if (move.mode === 'walk' && speed > WALKING && speed < CYCLING) {
    move.mode = 'bike';
    move.notes.push('記録では徒歩。速さから自転車にした');
  }
}

/** 移動の両端。滞在があれば、その場所。移動の記録は途中で始まったり切れたりするが、滞在の位置は正しい */
function edgesOf(moves: Move[], stayBetween: (from?: string, to?: string) => Stay | undefined, nearHome: (p: Position) => boolean): [Edge, Edge][] {
  const edge = (stay: Stay | undefined, at: Position, modes: (Mode | undefined)[]): Edge => ({
    at: stay?.at ?? at,
    modes: modes.filter((mode) => mode !== undefined),
    hours: stay ? minutes(stay.start, stay.end) / 60 : 0,
    night: !!stay && stay.start.slice(0, 10) < stay.end.slice(0, 10) && minutes(stay.start, stay.end) > 180,
    home: nearHome(stay?.at ?? at),
  });
  return moves.map((move, i) => {
    const [before, after] = [moves[i - 1], moves[i + 1]];
    // 続けて次の移動が始まるときは、前の終わりより次の始まりのほうが正しい（長い移動は終わりが切れやすい）
    const end = after && minutes(move.end, after.start) === 0 ? after.from : move.to;
    return [edge(stayBetween(before?.end, move.start), move.from, [before?.mode, move.mode]), edge(stayBetween(move.end, after?.start), end, [move.mode, after?.mode])];
  });
}

/** 出発から順に、速すぎる点を除く */
function passed({ mode, start, points }: Move, from: Position, to: Position): Position[] {
  // 飛行機は途中の記録がほとんどなく、船は沖の点が陸の電波塔の位置に飛ぶので、両端だけを通る所とする
  if (mode === 'plane' || mode === 'ship') return [from, to];
  const via = [from];
  let last = start;
  for (const { time, at } of points) {
    if (distance(via.at(-1)!, at) > Math.max(minutes(last, time) / 60, 1 / 60) * MAX_SPEED[mode]) continue;
    if (String(at) !== String(via.at(-1))) via.push(at);
    last = time;
  }
  return [...via, to];
}

/** 載せる距離（km）。線が遠回りしていることも、記録が途中で切れていることもある */
function measure(recorded: number, drawn: Drawn | undefined, straight: number) {
  if (!drawn || Math.abs(drawn.km - recorded) <= recorded * DIFFERENT) return { km: recorded };
  if (drawn.km < recorded || recorded < straight) return { km: drawn.km, note: `距離は線に沿って測り直した（記録は${round(recorded)}km）` };
  return { km: recorded, check: `線（${round(drawn.km)}km）が、記録（${round(recorded)}km）より長い。遠回りしているかもしれない` };
}

/** onLeg は、1区間できるたびに呼ばれる。done は、載せなかったものも含めて済んだ数。途中でやめるときは、ここで投げる */
export async function buildLog({ stays, trips, cars, track, homes }: Records, atlas: Atlas, onLeg?: (leg: Leg, done: number, all: number) => void | Promise<void>): Promise<Log> {
  const nearHome = (p: Position) => homes.some((home) => distance(home, p) < HOME_RADIUS);
  const stayBetween = (from?: string, to?: string) =>
    (from ? stays : stays.toReversed()).find((stay) => (!from || minutes(from, stay.start) >= 0) && (!to || minutes(stay.end, to) >= 0));

  const moves = joinTrains(trips);
  for (const move of moves) {
    fixMode(move);
    move.points = track.filter(({ time, at }) => minutes(move.start, time) > 0 && minutes(time, move.end) > 0 && !nearHome(at));
  }
  const edges = edgesOf(moves, stayBetween, nearHome);
  // 推測のバスで地名をバス停にしないよう、両端を決めた後に直す
  const driven = drivenOf(cars);
  for (const move of moves) {
    // バスは家の前まで来ないので、車のままにする。運転、タクシー、送迎は分けない
    const door = homes.some((home) => Math.min(distance(home, move.from), distance(home, move.to)) < DOOR);
    if (door || driven.has(move.start) || !cars.some(({ start }) => start === move.start)) continue;
    move.mode = 'bus';
    move.notes.push(RIDDEN);
  }

  // 自宅は、最寄りの駅に置き換える。自宅の位置は、地名を調べるときも外へ送らない
  const home = edges.flat().find((edge) => edge.home);
  const station = home && (await nearestStation(home.at, atlas));
  if (home && !station) throw new Error('自宅の最寄りの駅が見つかりません。自宅にかからない期間を指定してください');
  const outside = edges.flat().filter((edge) => !edge.home);
  const places = await namePlaces(outside, atlas);
  const placeOf = (edge: Edge): Place => (edge.home ? station! : places[outside.indexOf(edge)]!);

  // どこを通るかを先に全部決め、必要な地図をまとめて頼む
  const plans = moves.flatMap((move, i) => {
    const [from, to] = edges[i]!.map(placeOf) as [Place, Place];
    if (home && edges[i]!.some((edge) => edge.home)) {
      // 自宅と最寄りの駅の間は、載せない
      if (distance(from.at, to.at) < HOME_RADIUS) return [];
      move.points = move.points.filter(({ at }) => distance(home.at, at) > distance(home.at, station!.at));
      move.notes.push('自宅側は、最寄りの駅から始まる（終わる）形にした');
    }
    return [{ i, move, from, to, via: passed(move, from.at, to.at) }];
  });
  for (const { move, via } of plans) if (move.mode !== 'plane') atlas.prepare?.(move.mode, via);

  const legs: Leg[] = [];
  const checks: Log['checks'] = [];
  for (const { i, move, from, to, via } of plans) {
    const { mode, start, end, notes } = move;
    const track = mode === 'ship' ? move.points : undefined;
    const drawn = await draw({ mode, via, start, end, track }, atlas);
    const { km, note, check } = measure(move.km, drawn, distance(from.at, to.at));
    if (note) notes.push(note);

    const next = moves[i + 1];
    const cut = distance(move.to, to.at);
    const doubts = [
      !drawn && '道がつながらないので、記録の点を直線で結んだ',
      drawn?.how,
      check,
      speedOf({ km, start, end }) > (mode === 'bike' ? CYCLING : MAX_SPEED[mode]) && `${round(km)}km を${Math.round(minutes(start, end))}分で動いたことになる。時刻か手段が違う`,
      mode === 'car' && driven.has(start) && '往復のバスかもしれない',
      notes.includes(RIDDEN) && '車か自転車かもしれない',
      drawn && via.length > 2 && mode !== 'train' && drawn.off > STRAY && `記録の点が、線から最大 ${drawn.off.toFixed(1)}km 離れている`,
      !to.name && `着いた場所の名前が分からない（${to.at[1]}, ${to.at[0]}）`,
      to.others.length > 0 && `着いた場所「${to.name}」。ほかの候補: ${to.others.join('、')}（${to.at[1]}, ${to.at[0]}）`,
      cut > Math.max(HOME_RADIUS, move.km * DIFFERENT) && `記録は、着く${round(cut)}km手前で途切れている。着いた時刻は、もっと遅いかもしれない`,
      next && !stayBetween(end, next.start) && minutes(end, next.start) > GAP && `このあと ${clock(next.start)} まで記録がない`,
    ];
    checks.push(...doubts.filter((what) => typeof what === 'string' && what !== '').map((what) => ({ leg: legs.length, what: what as string })));
    legs.push({
      from: from.name ?? UNKNOWN, to: to.name ?? UNKNOWN, ...(to.others.length && { candidates: to.others }), start, end, mode, km: round(km),
      ...(drawn?.flight && { flight: drawn.flight }), ...(drawn?.borrowed && { borrowed: drawn.borrowed }),
      ...(notes.length && { note: notes.join('。') }), via, ...(track && { track }), path: drawn?.path ?? via,
    });
    await onLeg?.(legs.at(-1)!, i + 1, moves.length);
  }
  return { legs, checks };
}
