import type { APIRoute } from 'astro';

// 補正を試すページの見本。公開している旅行記の旅のログ（timeline.geojson）から、Google マップの書き出しの形を作り直す。
// 元の書き出しには自宅も入っているので使わない
const trips = import.meta.glob<string>('/src/content/blog/{oshima-2024,soya-2024-day*,hakodate-2026-day*}/timeline.geojson', { query: '?raw', import: 'default', eager: true });

const KINDS: Record<string, string> = { walk: 'WALKING', bike: 'CYCLING', train: 'IN_TRAIN', bus: 'IN_BUS', car: 'IN_PASSENGER_VEHICLE', taxi: 'IN_PASSENGER_VEHICLE', ship: 'IN_FERRY', plane: 'FLYING' };
/** 旅行記で直した所の、元の記録での手段 */
const RECORDED: Record<string, string> = {
  '2024-01-25T06:11': 'IN_PASSENGER_VEHICLE',
  '2024-01-25T07:15': 'WALKING',
  '2024-01-25T08:24': 'WALKING',
  '2024-01-25T13:05': 'IN_PASSENGER_VEHICLE',
  '2024-01-25T14:29': 'FLYING',
  '2024-12-30T19:39': 'IN_PASSENGER_VEHICLE',
  '2025-01-01T18:49': 'IN_PASSENGER_VEHICLE',
  '2026-09-15T09:14': 'IN_PASSENGER_VEHICLE',
};

const point = ([lng, lat]: number[]) => `${lat}°, ${lng}°`;
const lengthOf = (path: number[][]) => path.slice(1).reduce((sum, b, i) => {
  const a = path[i]!;
  return sum + Math.hypot((b[0]! - a[0]!) * Math.cos((a[1]! * Math.PI) / 180), b[1]! - a[1]!) * 111.2;
}, 0);

export const GET: APIRoute = () => {
  const legs = Object.values(trips)
    .flatMap((text) => JSON.parse(text).features)
    .filter(({ geometry }) => geometry.type === 'LineString')
    .map(({ properties, geometry }) => ({ ...properties, via: properties.via ?? geometry.coordinates, zones: properties.zones ?? ['+09:00', '+09:00'] }))
    .sort((a, b) => a.start.localeCompare(b.start));
  const semanticSegments = legs.flatMap(({ start, end, zones, mode, via, track, km, to }, i) => {
    const [startTime, endTime] = [`${start}:00.000${zones[0]}`, `${end}:00.000${zones[1]}`];
    const [began, ended] = [Date.parse(startTime), Date.parse(endTime)];
    const [offset] = [zones[0]].map((zone: string) => (zone === 'Z' ? 0 : (zone.startsWith('-') ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4))) * 60_000));
    // 通った所の時刻は旅のログに残していないので、道のりで割り当てる
    const whole = lengthOf(via) || 1;
    const points = track
      ? track.map(([time, ...at]: [string, number, number]) => ({ point: point(at), time: `${time}:00.000${zones[0]}` }))
      : via.slice(1, -1).map((at: number[], j: number) => ({ point: point(at), time: new Date(began + ((ended - began) * lengthOf(via.slice(0, j + 2))) / whole + offset!).toISOString().slice(0, 23) + zones[0] }));
    const next = legs[i + 1];
    const waits = next && Date.parse(`${next.start}:00${next.zones[0]}`) - ended;
    return [
      { startTime, endTime, activity: { start: { latLng: point(via[0]) }, end: { latLng: point(via.at(-1)) }, distanceMeters: km * 1000, topCandidate: { type: RECORDED[start] ?? KINDS[mode] } } },
      { startTime, endTime, timelinePath: points },
      ...(waits > 0 && waits < 18 * 3_600_000 ? [{ startTime: endTime, endTime: `${next.start}:00.000${next.zones[0]}`, visit: { hierarchyLevel: 0, topCandidate: { placeId: to, placeLocation: { latLng: point(via.at(-1)) } } } }] : []),
    ];
  });
  return new Response(JSON.stringify({ semanticSegments }), { headers: { 'Content-Type': 'application/json' } });
};
