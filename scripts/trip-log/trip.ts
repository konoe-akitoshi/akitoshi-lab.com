// タイムラインの記録から、旅のログの移動を作る。人もAIも挟まず、同じ記録からはいつも同じ形になる。
// 記録だけでは決まらないこと（バスか車か、店の名前の決め手など）は、決めた値と一緒に「確かめること」として返す
import type { Atlas } from './atlas';
import { namePlaces, nearestStation, type Place, type Stop } from './places';
import { draw, type Drawn } from './route';
import { decideModes } from './modes';
import { CYCLING, MAX_SPEED, movesOf, passed, speedOf, type End, type Move } from './moves';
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

/** 自宅からこの距離（km）までを、自宅とみなす */
const HOME_RADIUS = 0.5;
/** 自宅の最寄りの駅からこれより離れなかった移動は、駅までの行き来とみなす（km） */
const AROUND = 2;
/** 線の長さと記録の距離がこの割合より違えば、どちらかが間違っている */
const DIFFERENT = 0.2;
/** 記録の点が、線からこれより離れていれば知らせる（km） */
const STRAY = 0.2;
/** 道や線路のない所を、これより長く直線でつないだら知らせる（km） */
const BEYOND = 0.3;
/** 名前の分からない場所 */
const UNKNOWN = '？';
/** 記録のない時間がこれより長ければ知らせる（分） */
const GAP = 10;

const clock = (time: string) => time.slice(11, 16);

/** 移動の境目 */
interface Edge extends Stop {
  home: boolean;
}

/** 移動の両端に、名前を付けるのに要ることを添える */
function edgesOf(moves: Move[], nearHome: (p: Position) => boolean): [Edge, Edge][] {
  const edge = ({ at, stay }: End, modes: (Mode | undefined)[]): Edge => ({
    at,
    modes: modes.filter((mode) => mode !== undefined),
    hours: stay ? minutes(stay.start, stay.end) / 60 : 0,
    night: !!stay && stay.start.slice(0, 10) < stay.end.slice(0, 10) && minutes(stay.start, stay.end) > 180,
    home: nearHome(at),
  });
  return moves.map((move, i) => [edge(move.from, [moves[i - 1]?.recorded, move.recorded]), edge(move.to, [move.recorded, moves[i + 1]?.recorded])]);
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
  let moves = movesOf({ stays, trips, track });

  // 自宅は、最寄りの駅に置き換える。自宅の位置は、地図を取るときも外へ送らない
  const home = moves.flatMap(({ from, to }) => [from.at, to.at]).find(nearHome);
  const station = home && (await nearestStation(home, atlas));
  if (home && !station) throw new Error('自宅の最寄りの駅が見つかりません。自宅にかからない期間を指定してください');
  const outward = (p: Position) => (nearHome(p) ? station!.at : p);
  for (const move of moves) move.points = move.points.filter(({ at }) => !nearHome(at));
  // 手段や地名を決めている間に、要ると分かっている地図を取り始める
  const prepare = (move: Move, via: Position[]) => move.mode !== 'plane' && atlas.prepare?.(move.mode, via);
  for (const move of moves) if (!move.unsure) prepare(move, passed(move, outward(move.from.at), outward(move.to.at)));
  moves = await decideModes(moves, { cars, homes, outward }, atlas);
  const edges = edgesOf(moves, nearHome);
  const outside = edges.flat().filter((edge) => !edge.home);
  const places = await namePlaces(outside, atlas);
  const placeOf = (edge: Edge): Place => (edge.home ? station! : places[outside.indexOf(edge)]!);

  // どこを通るかを先に全部決め、残りの地図もまとめて頼む
  const plans = moves.flatMap((move, i) => {
    const [from, to] = edges[i]!.map(placeOf) as [Place, Place];
    if (home && edges[i]!.some((edge) => edge.home)) {
      move.points = move.points.filter(({ at }) => distance(home, at) > distance(home, station!.at));
      // 自宅と最寄りの駅の間は、載せない。遠くを回って戻った移動は載せる
      if (distance(from.at, to.at) < HOME_RADIUS && !move.points.some(({ at }) => distance(station!.at, at) > AROUND)) return [];
      move.notes.push('自宅側は、最寄りの駅から始まる（終わる）形にした');
    }
    return [{ i, move, from, to, via: passed(move, from.at, to.at) }];
  });
  for (const { move, via } of plans) prepare(move, via);

  const legs: Leg[] = [];
  const checks: Log['checks'] = [];
  for (const { i, move, from, to, via } of plans) {
    const { mode, start, end, notes } = move;
    const track = mode === 'ship' ? move.points : undefined;
    const drawn = await draw({ mode, via, start, end, track }, atlas);
    const { km, note, check } = measure(move.km, drawn, distance(from.at, to.at));
    if (note) notes.push(note);

    const next = moves[i + 1];
    const doubts = [
      !drawn && '道がつながらないので、記録の点を直線で結んだ',
      drawn?.how,
      check,
      drawn && drawn.added > BEYOND && `道や線路が端まで届かず、${drawn.added.toFixed(1)}km を直線でつないだ`,
      ...move.doubts,
      speedOf({ km, start, end }) > (mode === 'bike' ? CYCLING : MAX_SPEED[mode]) && `${round(km)}km を${Math.round(minutes(start, end))}分で動いたことになる。時刻か手段が違う`,
      drawn && via.length > 2 && mode !== 'train' && drawn.off > STRAY && `記録の点が、線から最大 ${drawn.off.toFixed(1)}km 離れている`,
      !to.name && `着いた場所の名前が分からない（${to.at[1]}, ${to.at[0]}）`,
      to.area && `着いた場所の名前がないので、地区の名前にした（${to.at[1]}, ${to.at[0]}）`,
      to.others.length > 0 && `着いた場所「${to.name}」。ほかの候補: ${to.others.join('、')}（${to.at[1]}, ${to.at[0]}）`,
      next && !move.to.stay && minutes(end, next.start) > GAP && `このあと ${clock(next.start)} まで記録がない`,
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
