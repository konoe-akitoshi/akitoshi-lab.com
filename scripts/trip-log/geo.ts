// 位置と距離。どの部品からも使う

/** GeoJSON の決まりで 経度, 緯度 の順 */
export type Position = [lng: number, lat: number];
/** その時刻にいた場所。時刻は、時差の付いた現地の時刻（2024-12-29T08:00:00+09:00） */
export interface Fix {
  time: string;
  at: Position;
}

export type Mode = 'walk' | 'bike' | 'train' | 'bus' | 'car' | 'taxi' | 'ship' | 'plane';

/** 距離（km）の書き方。短いほど細かく */
export const round = (km: number) => Number(km.toFixed(km < 1 ? 2 : km < 10 ? 1 : 0));

const flat = (lat: number) => Math.cos((lat * Math.PI) / 180);
/** 経度の差。日付変更線をまたいでも、近いほうで測る */
export const eastward = (from: number, to: number) => ((to - from + 540) % 360) - 180;
/** 2点の距離（km）。近ければ平らな地面、遠ければ地球の丸みに沿って測る */
export const distance = (a: Position, b: Position) => {
  const [x, y] = [eastward(a[0], b[0]), b[1] - a[1]];
  if (Math.abs(x) < 5 && Math.abs(y) < 5) return Math.hypot(x * flat((a[1] + b[1]) / 2), y) * 111.2;
  const half = (degrees: number) => Math.sin((degrees * Math.PI) / 360) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(half(y) + flat(a[1]) * flat(b[1]) * half(x)));
};
/** 2つの時刻の間（分）。時差が違ってもよい */
export const minutes = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 60_000;
/** 分を足す。時差は、渡さなければ元のまま */
export const later = (time: string, by: number, zone = time.match(/(Z|[+-]\d{2}:\d{2})$/)?.[0] ?? 'Z') => {
  const shift = zone === 'Z' ? 0 : (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4)));
  return new Date(Date.parse(time) + (by + shift) * 60_000).toISOString().slice(0, 19) + zone;
};
/** 日付変更線をまたぐ線の経度を、180度を越えて続く値にする。そのまま描くと、地図を逆に回ってしまう */
export const unwrap = (path: Position[]) => {
  let last = path[0]?.[0] ?? 0;
  return path.map(([lng, lat]): Position => [(last = lng + 360 * Math.round((last - lng) / 360)), lat]);
};
/** 地球の上での最短の道（大圏） */
export const greatCircle = (from: Position, to: Position): Position[] => {
  const point = ([lng, lat]: Position) => [flat(lat) * Math.cos((lng * Math.PI) / 180), flat(lat) * Math.sin((lng * Math.PI) / 180), Math.sin((lat * Math.PI) / 180)] as const;
  const [a, b] = [point(from), point(to)];
  const angle = distance(from, to) / 6371;
  const parts = Math.max(1, Math.ceil(distance(from, to) / 100));
  return Array.from({ length: parts + 1 }, (_, i): Position => {
    if (i === 0 || i === parts) return i ? to : from;
    const [x, y, z] = a.map((n, axis) => Math.sin(angle * (1 - i / parts)) * n + Math.sin((angle * i) / parts) * b[axis]!) as [number, number, number];
    return [(Math.atan2(y, x) * 180) / Math.PI, (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI];
  });
};
/** 点と線分の距離（km） */
export const toSegment = (p: Position, a: Position, b: Position) => {
  const [ax, ay, bx, by] = [(a[0] - p[0]) * flat(p[1]), a[1] - p[1], (b[0] - p[0]) * flat(p[1]), b[1] - p[1]];
  const [dx, dy] = [bx - ax, by - ay];
  const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(ax + t * dx, ay + t * dy) * 111.2;
};

/** 見た目が変わらない範囲で点を減らす。tolerance は許すずれ（km） */
export const thin = (path: Position[], tolerance = 0.006): Position[] => {
  let [far, at] = [0, 0];
  for (let i = 1; i < path.length - 1; i++) {
    const d = toSegment(path[i]!, path[0]!, path.at(-1)!);
    if (d > far) [far, at] = [d, i];
  }
  return far > tolerance ? [...thin(path.slice(0, at + 1), tolerance).slice(0, -1), ...thin(path.slice(at), tolerance)] : [path[0]!, path.at(-1)!];
};
