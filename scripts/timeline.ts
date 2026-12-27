// Google マップのタイムラインの書き出し（タイムライン.json）から、旅のログの元になる移動を GeoJSON で切り出す。
//
//   bun scripts/timeline.ts <タイムライン.json> <開始> <終了> > <出力先>
//   例: bun scripts/timeline.ts ~/タイムライン.json 2024-12-29T08:00 2024-12-29T23:59
//
// 期間の中の移動を、短いものも含めて全部、記録の位置のまま出す。要らないものは、見てから消す。
// 滞在は画面（標準エラー）にだけ出す。地名は入らないので「？」を書き換える。
// 自宅にかかる区間には home: true が付く。最寄りの駅から始まる形に直して home を消すまで、ビルドが通らない。
// 元のファイルには自宅も入っているので、リポジトリには置かない。続きの手順は .claude/skills/trip-log/SKILL.md
import { readFileSync } from 'node:fs';
import { distance, format, type Position } from './lib/timeline';
import type { Mode } from '../src/components/blog/timeline/modes';

const [file, from, to] = process.argv.slice(2);
if (!file || !from || !to) {
  console.error('usage: bun scripts/timeline.ts <タイムライン.json> <開始> <終了>');
  process.exit(1);
}

const MODES: Record<string, Mode> = {
  FLYING: 'plane', IN_TRAIN: 'train', IN_SUBWAY: 'train', IN_TRAM: 'train', IN_BUS: 'bus',
  IN_FERRY: 'ship', CYCLING: 'bike', WALKING: 'walk', RUNNING: 'walk', IN_PASSENGER_VEHICLE: 'car',
};
/** これより速い点は、測位が飛んだものとして捨てる（km/h） */
const MAX_SPEED: Record<Mode, number> = { walk: 12, bike: 45, bus: 120, car: 120, taxi: 120, ship: 80, train: 330, plane: 1000 };
/** 自宅からこの距離（km）までを、自宅にかかるとみなす */
const HOME_RADIUS = 0.5;

/** "35.5°, 139.7°" を 経度, 緯度 の順にする */
const position = (text: string): Position => {
  const [lat, lng] = text.match(/-?\d+(\.\d+)?/g)!.map(Number);
  return [Number(lng!.toFixed(5)), Number(lat!.toFixed(5))];
};
/** 現地の時刻のまま（時差は落とす） */
const local = (time: string) => time.slice(0, 16);

const { semanticSegments: segments } = JSON.parse(readFileSync(file, 'utf8'));
const homes: Position[] = segments
  .filter((s: any) => /HOME/.test(s.visit?.topCandidate?.semanticType ?? ''))
  .map((s: any) => position(s.visit.topCandidate.placeLocation.latLng));
const nearHome = (p: Position) => homes.some((home) => distance(home, p) < HOME_RADIUS);
const track: { time: string; at: Position }[] = segments
  .flatMap((s: any) => s.timelinePath ?? [])
  .map((p: any) => ({ time: p.time, at: position(p.point) }));

const features: object[] = [];
for (const { visit, activity, startTime, endTime } of segments) {
  if (endTime < from || startTime > to) continue;
  if (visit?.topCandidate?.placeLocation) {
    const at = position(visit.topCandidate.placeLocation.latLng);
    console.error(`${local(startTime)}〜${endTime.slice(11, 16)} 滞在 ${nearHome(at) ? '自宅' : `${at[1]}, ${at[0]}`}`);
  }
  if (!activity) continue;

  const mode = MODES[activity.topCandidate.type] ?? 'car';
  const via = [position(activity.start.latLng)];
  // 飛行機は途中の記録がほとんどないので、両端だけを結ぶ
  if (mode !== 'plane') {
    let last = startTime;
    for (const point of track.filter((p) => p.time > startTime && p.time < endTime)) {
      const hours = Math.max((Date.parse(point.time) - Date.parse(last)) / 3_600_000, 1 / 60);
      if (distance(via.at(-1)!, point.at) > hours * MAX_SPEED[mode]) continue;
      via.push(point.at);
      last = point.time;
    }
  }
  via.push(position(activity.end.latLng));

  const points = via.filter((p, i) => i === 0 || String(p) !== String(via[i - 1]));
  const meters = activity.distanceMeters;
  const km = Number((meters / 1000).toFixed(meters < 1000 ? 2 : meters < 10_000 ? 1 : 0));
  features.push({
    type: 'Feature',
    properties: { from: '？', to: '？', start: local(startTime), end: local(endTime), mode, km, ...(points.some(nearHome) && { home: true }), via: points },
    geometry: { type: 'LineString', coordinates: points },
  });
}
process.stdout.write(format(features));
