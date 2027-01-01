// タイムラインの記録から、旅のログの移動を作る。人もAIも挟まず、同じ記録からはいつも同じ形になる。
// 記録だけでは決まらないこと（バスか車か、店の名前の決め手など）は、決めた値と一緒に「確かめること」として返す
import type { Atlas } from './atlas';
import { drawParts, unknownOf, type Part } from './basis';
import { namePlaces, type Place, type Stop } from './places';
import type { Drawn } from './route';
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
  /** path を、記録の裏付けで分けたもの。人が確かめていない線は、こちらで見せる */
  parts: Part[];
}
export interface Log {
  legs: Leg[];
  /** 記録だけでは決めきれず、あとで確かめること。leg は区間の番号 */
  checks: { leg?: number; what: string }[];
}

/** 自宅からこの距離（km）までを、自宅とみなす */
const AT_HOME = 0.15;
/** 滞在の場所が、いた所からこれより離れていれば、別の場所とみなす（km） */
const SAME_VENUE = 1;
/** 自宅の名前 */
const HOME = '自宅';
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

/** 移動の境目。at は名前を探す所で、seen は実際にいた所 */
interface Edge extends Stop {
  seen: Position;
  home: boolean;
}

/** 移動の両端に、名前を付けるのに要ることを添える */
function edgesOf(moves: Move[], homes: Position[]): [Edge, Edge][] {
  const edge = ({ at: seen, stay }: End, modes: (Mode | undefined)[]): Edge => {
    // 滞在の場所は、施設を見分けるには正しいが、遠すぎれば違う施設
    const at = stay && distance(stay.at, seen) < SAME_VENUE ? stay.at : seen;
    return {
      at,
      seen,
      modes: modes.filter((mode) => mode !== undefined),
      hours: stay ? minutes(stay.start, stay.end) / 60 : 0,
      night: !!stay && stay.start.slice(0, 10) < stay.end.slice(0, 10) && minutes(stay.start, stay.end) > 180,
      home: homes.some((home) => distance(home, at) < AT_HOME),
    };
  };
  return moves.map((move, i) => [edge(move.from, [moves[i - 1]?.recorded, move.recorded]), edge(move.to, [move.recorded, moves[i + 1]?.recorded])]);
}

/** 載せる距離（km）。線が遠回りしていることも、記録が途中で切れていることもある */
export function measure(recorded: number, drawn: Drawn | undefined, straight: number) {
  if (!drawn || Math.abs(drawn.km - recorded) <= recorded * DIFFERENT) return { km: recorded };
  if (drawn.km < recorded || recorded < straight) return { km: drawn.km, note: `距離は線に沿って測り直した（記録は${round(recorded)}km）` };
  return { km: recorded, check: `線（${round(drawn.km)}km）が、記録（${round(recorded)}km）より長い。遠回りしているかもしれない` };
}

/** 自宅も記録のまま入る。公開するものは hideHomes を通す。onLeg は、1区間できるたびに呼ばれる。done は済んだ数。途中でやめるときは、ここで投げる */
export async function buildLog({ stays, trips, cars, track, homes }: Records, atlas: Atlas, onLeg?: (leg: Leg, done: number, all: number) => void | Promise<void>): Promise<Log> {
  let moves = movesOf({ stays, trips, track });
  // 手段や地名を決めている間に、要ると分かっている地図を取り始める
  const prepare = (move: Move, via: Position[]) => move.mode !== 'plane' && atlas.prepare?.(move.mode, via);
  for (const move of moves) if (!move.unsure) prepare(move, passed(move, move.from.at, move.to.at));
  moves = await decideModes(moves, { cars, homes }, atlas);
  const edges = edgesOf(moves, homes);
  const outside = edges.flat().filter((edge) => !edge.home);
  const places = await namePlaces(outside, atlas);
  const placeOf = (edge: Edge): Place => {
    // 自宅は、あとで隠せるよう、自宅の位置のままにする
    if (edge.home) return { name: HOME, at: edge.at, others: [] };
    const place = places[outside.indexOf(edge)]!;
    return place.at === edge.at ? { ...place, at: edge.seen } : place;
  };

  // どこを通るかを先に全部決め、残りの地図もまとめて頼む
  const plans = moves.map((move, i) => {
    const [from, to] = edges[i]!.map(placeOf) as [Place, Place];
    return { i, move, from, to, via: passed(move, from.at, to.at) };
  });
  for (const { move, via } of plans) prepare(move, via);

  const legs: Leg[] = [];
  const checks: Log['checks'] = [];
  for (const { i, move, from, to, via } of plans) {
    const { mode, start, end, notes } = move;
    const track = mode === 'ship' ? move.points : undefined;
    // 補った移動は、手段も見当なので、確かとはみなさない
    const { drawn, path, parts, doubtful } = await drawParts({ mode, via, start, end, track }, atlas, move.unsure === 'guessed');
    const unclear = mode === 'plane' || mode === 'ship' ? 0 : unknownOf(parts);
    const { km, note, check } = measure(move.km, drawn, distance(from.at, to.at));
    if (note) notes.push(note);

    const next = moves[i + 1];
    const doubts = [
      !drawn && '道がつながらないので、記録の点を直線で結んだ',
      drawn?.how,
      check,
      drawn && unclear > BEYOND && `記録がなく、どこを通ったか決まらない所が、直線で約${round(unclear)}km ある`,
      doubtful > 0 && `記録の短い途切れを、通りそうな道でつないだ（約${round(doubtful)}km）。別の道かもしれない`,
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
      ...(notes.length && { note: notes.join('。') }), via, ...(track && { track }), path, parts,
    });
    await onLeg?.(legs.at(-1)!, i + 1, moves.length);
  }
  return { legs, checks };
}
