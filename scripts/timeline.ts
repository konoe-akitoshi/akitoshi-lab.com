// Google マップのタイムラインの書き出し（タイムライン.json）から、旅行記に載せる行程を GeoJSON で切り出す。
//
//   bun scripts/timeline.ts <タイムライン.json> <開始> <終了> > src/content/blog/<記事>/timeline.geojson
//   例: bun scripts/timeline.ts ~/タイムライン.json 2024-12-29T13:00 2024-12-29T23:59
//
// 元のファイルには自宅も入っているので、リポジトリには置かない。出るのは指定した期間の移動だけで、
// 道筋は約1km 単位に丸める。地名は入らないので、"？" を手で書き換える（書き換えるまでビルドが通らない）。
// 出発地や到着地が自宅や宿の区間は、公開する前に消すこと。
import { readFileSync } from 'node:fs';

const [file, from, to] = process.argv.slice(2);
if (!file || !from || !to) {
  console.error('usage: bun scripts/timeline.ts <タイムライン.json> <開始> <終了>');
  process.exit(1);
}

type Point = [number, number];
/** 画面に出す最短の移動（m）。駅前を歩いた程度のものは省く */
const MIN_DISTANCE = 2500;
const MODES: Record<string, string> = {
  FLYING: 'plane', IN_TRAIN: 'train', IN_SUBWAY: 'train', IN_TRAM: 'train', IN_BUS: 'bus',
  IN_FERRY: 'ship', CYCLING: 'bike', WALKING: 'walk', RUNNING: 'walk', IN_PASSENGER_VEHICLE: 'car',
};

/** これより速い点は、測位が飛んだものとして捨てる（km/h） */
const MAX_SPEED: Record<string, number> = { walk: 12, bike: 45, bus: 120, car: 120, ship: 80, train: 330, plane: 1000 };
/** 同じ手段の移動は、間がこれより短ければ1つにまとめる（分） */
const MERGE_GAP = 30;

const point = (text: string): Point => text.match(/-?\d+(\.\d+)?/g)!.slice(0, 2).map(Number) as Point;
const round = ([lat, lng]: Point): Point => [Math.round(lat * 100) / 100, Math.round(lng * 100) / 100];
const radian = Math.PI / 180;
/** 2点の距離（m） */
const distance = (a: Point, b: Point) => {
  const h =
    Math.sin(((b[0] - a[0]) * radian) / 2) ** 2 +
    Math.cos(a[0] * radian) * Math.cos(b[0] * radian) * Math.sin(((b[1] - a[1]) * radian) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
};

const { semanticSegments } = JSON.parse(readFileSync(file, 'utf8'));
const track: { time: string; at: Point }[] = semanticSegments
  .flatMap((segment: any) => segment.timelinePath ?? [])
  .map((p: any) => ({ time: p.time, at: point(p.point) }));

const features = semanticSegments
  .filter((s: any) => s.activity && s.startTime >= from && s.endTime <= to && s.activity.distanceMeters >= MIN_DISTANCE)
  .map((s: any) => {
    const { activity } = s;
    const mode = MODES[activity.topCandidate.type] ?? 'car';
    const start = point(activity.start.latLng);
    const end = point(activity.end.latLng);
    const path = [start];
    // 飛行機は途中の記録がほとんどないので、両端だけを結ぶ
    if (mode !== 'plane') {
      let last = s.startTime;
      for (const { time, at } of track.filter((p) => p.time > s.startTime && p.time < s.endTime)) {
          const hours = (Date.parse(time) - Date.parse(last)) / 3_600_000;
        if (distance(path.at(-1)!, at) / 1000 > Math.max(hours, 1 / 60) * MAX_SPEED[mode]!) continue;
        path.push(at);
        last = time;
      }
    }
    path.push(end);
    return {
      from: '？',
      to: '？',
      // 現地の時刻のまま（時差は落とす）
      start: s.startTime.slice(0, 16),
      end: s.endTime.slice(0, 16),
      mode,
      km: Math.round(activity.distanceMeters / 1000),
      path,
    };
  })
  .reduce((all: any[], leg: any) => {
    const last = all.at(-1);
    if (last?.mode === leg.mode && Date.parse(leg.start) - Date.parse(last.end) < MERGE_GAP * 60_000) {
      Object.assign(last, { end: leg.end, km: last.km + leg.km, path: [...last.path, ...leg.path] });
      return all;
    }
    return [...all, leg];
  }, [])
  .map(({ path, ...properties }: any) => ({
    type: 'Feature',
    properties,
    geometry: {
      type: 'LineString',
      // GeoJSON は 経度, 緯度 の順
      coordinates: path
        .map(round)
        .filter((p: Point, i: number, all: Point[]) => i === 0 || String(p) !== String(all[i - 1]))
        .map(([lat, lng]: Point) => [lng, lat]),
    },
  }));

console.log(
  JSON.stringify({ type: 'FeatureCollection', features }, null, 2).replace(/\[\s+(-?[\d.]+),\s+(-?[\d.]+)\s+\]/g, '[$1, $2]').replace(/\],\s+\[/g, '], ['),
);
