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

/** 分を足す。時差は、渡さなければ元のまま */
const later = (time: string, by: number, zone = time.match(/(Z|[+-]\d{2}:\d{2})$/)?.[0] ?? 'Z') => {
  const shift = zone === 'Z' ? 0 : (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4)));
  return new Date(Date.parse(time) + (by + shift) * 60_000).toISOString().slice(0, 19) + zone;
};
/** iPhone の書き出しは並びも名前も違うので、Android の形にそろえる */
const fromIPhone = ({ startTime, endTime, visit, activity, timelinePath }: any) => ({
  startTime,
  endTime,
  ...(visit?.topCandidate?.placeLocation && { visit: { hierarchyLevel: Number(visit.hierarchyLevel ?? 0), topCandidate: { ...visit.topCandidate, placeId: visit.topCandidate.placeID, placeLocation: { latLng: visit.topCandidate.placeLocation } } } }),
  ...(activity?.start && activity.end && { activity: { start: { latLng: activity.start }, end: { latLng: activity.end }, distanceMeters: Number(activity.distanceMeters), topCandidate: { type: String(activity.topCandidate?.type).toUpperCase().replaceAll(' ', '_') } } }),
  ...(timelinePath && { timelinePath: timelinePath.map(({ point, durationMinutesOffsetFromStartTime }: any) => ({ point, time: later(startTime, Number(durationMinutesOffsetFromStartTime)) })) }),
});

/** iPhone の書き出しは、位置の点だけが UTC で入っている。日で取り出せるよう、直前の移動か滞在の時差に直す */
function rezone(data: any[]): any[] {
  const zones = data.flatMap(({ startTime }) => (/[+-]\d{2}:\d{2}$/.test(startTime ?? '') ? [{ at: Date.parse(startTime), zone: startTime.slice(-6) as string }] : [])).sort((a, b) => a.at - b.at);
  const local = (time: string) => {
    if (!zones.length || !time?.endsWith('Z')) return time;
    const { zone } = zones.findLast(({ at }) => at <= Date.parse(time)) ?? zones[0]!;
    return later(time, 0, zone);
  };
  return data.map((item) => (item.timelinePath ? { ...item, startTime: local(item.startTime), endTime: local(item.endTime) } : item));
}

function segmentsOf(json: string): any[] {
  const data = JSON.parse(json);
  if (Array.isArray(data?.semanticSegments)) return data.semanticSegments;
  if (Array.isArray(data) && data.some((item) => item?.startTime && (item.visit || item.activity || item.timelinePath))) return rezone(data).map(fromIPhone);
  throw new Error('Google マップのタイムラインの書き出しではないようです');
}

const tripsIn = (segments: any[]): Trip[] => segments
  .filter(({ activity }) => activity?.start?.latLng && activity.end?.latLng)
  .map(({ startTime, endTime, activity }) => ({
    start: tidy(startTime), end: tidy(endTime), mode: MODES[activity.topCandidate.type] ?? 'car', kind: activity.topCandidate.type,
    from: position(activity.start.latLng), to: position(activity.end.latLng), km: activity.distanceMeters / 1000,
  }));

/**
 * 書き出しを読む。返ってくる関数に期間（現地の時刻）を渡すと、それにかかる記録を取り出す。
 * 自宅と、車を戻したかどうかは、期間の外の記録からも探す
 */
export function openGoogle(json: string): (from: string, to: string) => Records {
  const all = segmentsOf(json);
  const homes = [...new Set(all.filter(({ visit }) => /HOME/i.test(visit?.topCandidate?.semanticType ?? '') && visit.topCandidate.placeLocation).map(({ visit }): string => visit.topCandidate.placeLocation.latLng))].map(position);
  // バイクは運転する人しか乗らないので、バスと間違えない。種類の分からないものも、車のままにする
  const cars = tripsIn(all).filter(({ kind }) => kind === 'IN_PASSENGER_VEHICLE');
  return (from, to) => {
    const segments = all.filter(({ startTime, endTime }) => endTime >= from && startTime <= to);
    const stays = segments
      // 大きな施設の中の細かい滞在（hierarchyLevel 1 以上）は、外側の滞在と重なる
      .filter(({ visit }) => visit?.topCandidate?.placeLocation && !visit.hierarchyLevel)
      .map(({ startTime, endTime, visit: { topCandidate } }) => ({ start: tidy(startTime), end: tidy(endTime), at: position(topCandidate.placeLocation.latLng), id: topCandidate.placeId }));
    const track = segments.flatMap(({ timelinePath = [] }) => timelinePath).map(({ time, point }) => ({ time: tidy(time), at: position(point) }));
    return { stays, trips: tripsIn(segments), cars, track, homes };
  };
}
