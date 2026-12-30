// Google マップのタイムラインの書き出しを読む。形の違いはここで吸収し、ほかの部品は Google のことを知らない
import type { Mode, Position } from './geo';
import type { Records, Trip } from './trip';

const MODES: Record<string, Mode> = {
  FLYING: 'plane', IN_TRAIN: 'train', IN_SUBWAY: 'train', IN_TRAM: 'train', IN_BUS: 'bus',
  IN_FERRY: 'ship', CYCLING: 'bike', WALKING: 'walk', RUNNING: 'walk', IN_PASSENGER_VEHICLE: 'car', MOTORCYCLING: 'car',
};
/** "35.5°, 139.7°" を 経度, 緯度 の順にする */
const position = (text: string): Position => {
  const [lat, lng] = text.match(/-?\d+(\.\d+)?/g)!.map(Number);
  return [Number(lng!.toFixed(5)), Number(lat!.toFixed(5))];
};
/** 秒より細かい所を落とす。時差は残す */
const tidy = (time: string) => time.replace(/\.\d+/, '');

/** 期間（現地の時刻）にかかる記録を取り出す。自宅と、車を戻したかどうかは、期間の外の記録からも探す */
export function readGoogle(json: string, from: string, to: string): Records {
  const { semanticSegments } = JSON.parse(json);
  const segments = semanticSegments.filter(({ startTime, endTime }: any) => endTime >= from && startTime <= to);
  const homes = semanticSegments.filter(({ visit }: any) => /HOME/.test(visit?.topCandidate?.semanticType ?? '')).map(({ visit }: any) => position(visit.topCandidate.placeLocation.latLng));
  const stays = segments
    // 大きな施設の中の細かい滞在（hierarchyLevel 1 以上）は、外側の滞在と重なる
    .filter(({ visit }: any) => visit?.topCandidate?.placeLocation && !visit.hierarchyLevel)
    .map(({ startTime, endTime, visit: { topCandidate } }: any) => ({ start: tidy(startTime), end: tidy(endTime), at: position(topCandidate.placeLocation.latLng), id: topCandidate.placeId }));
  const tripsIn = (all: any[]): Trip[] => all
    .filter(({ activity }) => activity)
    .map(({ startTime, endTime, activity }) => ({
      start: tidy(startTime), end: tidy(endTime), mode: MODES[activity.topCandidate.type] ?? 'car', kind: activity.topCandidate.type,
      from: position(activity.start.latLng), to: position(activity.end.latLng), km: activity.distanceMeters / 1000,
    }));
  const trips = tripsIn(segments);
  // バイクは運転する人しか乗らないので、バスと間違えない。種類の分からないものも、車のままにする
  const cars = tripsIn(semanticSegments).filter(({ kind }) => kind === 'IN_PASSENGER_VEHICLE');
  const track = segments.flatMap(({ timelinePath = [] }: any) => timelinePath).map(({ time, point }: any) => ({ time: tidy(time), at: position(point) }));
  return { stays, trips, cars, track, homes };
}
