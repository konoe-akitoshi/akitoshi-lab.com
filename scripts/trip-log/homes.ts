// 公開する前に、自宅を隠す。補正の結果だけを受け取り、自宅のまわりを最寄りの駅に置き換えて、線を引き直す
import type { Atlas } from './atlas';
import { partsOf } from './basis';
import { distance, round, type Position } from './geo';
import { nearestStation, type Place } from './places';
import { draw } from './route';
import { measure, type Leg, type Log } from './trip';

/** 自宅からこの距離（km）までを隠す */
const HIDDEN = 0.5;
/** 最寄りの駅からこれより離れなかった移動は、駅までの行き来とみなす（km） */
const AROUND = 2;

/** 自宅と最寄りの駅の間の移動は消え、ほかは最寄りの駅から始まる（終わる）形になる */
export async function hideHomes({ legs, checks }: Log, homes: Position[], atlas: Atlas): Promise<Log> {
  const homeBy = (p: Position) => homes.find((home) => distance(home, p) < HIDDEN);
  const stations = new Map<Position, Promise<Place | undefined>>();
  const stationOf = async (home: Position) => {
    if (!stations.has(home)) stations.set(home, nearestStation(home, atlas));
    const station = await stations.get(home)!;
    if (!station) throw new Error('自宅の最寄りの駅が見つかりません。自宅にかからない期間を指定してください');
    return { ...station, home };
  };

  const hide = async (leg: Leg): Promise<Leg | undefined> => {
    if (![...leg.via, ...(leg.track ?? []).map(({ at }) => at)].some(homeBy)) return leg;
    const [first, last] = [homeBy(leg.via[0]!), homeBy(leg.via.at(-1)!)];
    const [from, to] = await Promise.all([first && stationOf(first), last && stationOf(last)]);
    const ends = [from, to].filter((end) => end !== undefined);
    // 駅より自宅に近い点も、自宅のある向きの手がかりになるので落とす
    const open = (p: Position) => !homeBy(p) && ends.every(({ home, at }) => distance(home, p) > distance(home, at));
    const middle = leg.via.slice(1, -1).filter(open);
    const via = [from?.at ?? leg.via[0]!, ...middle, to?.at ?? leg.via.at(-1)!];
    if (ends.length && distance(via[0]!, via.at(-1)!) < HIDDEN && !middle.some((p) => distance(via[0]!, p) > AROUND)) return undefined;

    const { candidates, note, track, ...rest } = leg;
    const shown = track?.filter(({ at }) => open(at));
    const drawn = await draw({ ...rest, via, track: shown }, atlas);
    const { km } = measure(leg.km, drawn, distance(via[0]!, via.at(-1)!));
    const notes = [note, ends.length && '自宅側は、最寄りの駅から始まる（終わる）形にした'].filter(Boolean);
    return {
      ...rest, from: from?.name ?? leg.from, to: to?.name ?? leg.to, ...(candidates && !to && { candidates }), km: round(km),
      ...(notes.length && { note: notes.join('。') }), via, ...(shown && { track: shown }), path: drawn?.path ?? via,
      parts: partsOf(leg.mode, drawn?.path ?? via, via, !drawn ? 'unknown' : leg.parts.some(({ basis }) => basis === 'record') ? drawn.most : 'guess'),
    };
  };

  const hidden = await Promise.all(legs.map(hide));
  const kept = [...hidden.keys()].filter((i) => hidden[i]);
  return {
    legs: kept.map((i) => hidden[i]!),
    checks: checks.flatMap(({ leg, what }) => (leg === undefined ? [{ what }] : kept.includes(leg) ? [{ leg: kept.indexOf(leg), what }] : [])),
  };
}
