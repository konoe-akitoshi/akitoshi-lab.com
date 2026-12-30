// 旅のログの線を、実際の道、線路、航路、飛行機の航跡に沿って引き直す。
//
//   bun scripts/timeline-route.ts <記事のフォルダ名> [区間の番号（0から）...]
//
// timeline.geojson の各区間の via（通った所。最初が出発地、最後が到着地）を順に通る道を、OpenStreetMap から選び、
// geometry に書く。via がなければ、今の geometry を via として残してから引く。道筋を直したいときは via だけを直す。
//
// 飛行機は、その日のその便の航跡を探す（trip-log/flight.ts）。見つけた便名は flight に書く。便名が分かっているときは、
// 先に flight を書いておくと、その便だけを探す。その日の記録が途切れていれば、
// 最近同じ区間を飛んだ便から1つ選んで使い、borrowed にその便名と日付を書く。船は、その日の航跡を無料で公開している所が
// 見つかっていないので、OpenStreetMap の定期航路を、スマホの記録（track）のうち船らしく動いた点に合わせて使う（trip-log/ferry.ts）。
// なければ、飛行機は最短の道で、船は via を直線で結ぶ。
//
// 結果の「ずれ」が大きいか、「道なり」と記録の距離が大きく違うときは、via が間違っているか、記録が抜けている。
import { readFileSync, writeFileSync } from 'node:fs';
import { distance, draw, format, round, type Position } from './trip-log';
import { overpassAtlas } from './trip-log/overpass';
import { modeNames } from '../src/components/blog/timeline/modes';

const [slug, ...only] = process.argv.slice(2);
if (!slug) {
  console.error('usage: bun scripts/timeline-route.ts <記事のフォルダ名> [区間の番号...]');
  process.exit(1);
}
const file = `src/content/blog/${slug}/timeline.geojson`;
const { features } = JSON.parse(readFileSync(file, 'utf8'));
const legs = features.filter((feature: any) => feature.geometry.type === 'LineString');
let failed = false;
/** zones を書いていない、前からある記事の時差 */
const JAPAN = ['+09:00', '+09:00'];

for (const [i, { properties, geometry }] of legs.entries()) {
  if (only.length && !only.includes(String(i))) continue;
  const { mode, start, end, zones: [departed, arrived] = JAPAN, flight, track } = properties;
  if (!modeNames.includes(mode)) throw new Error(`${i}番目の区間の mode「${mode}」は使えません（${modeNames.join(' / ')}）`);
  const via: Position[] = (properties.via ??= geometry.coordinates);
  const name = `${i} ${mode} ${properties.from}→${properties.to}`;
  const drawn = await draw({ mode, via, start: start + departed, end: end + arrived, flight, track: track?.map(([time, ...at]: [string, number, number]) => ({ time: time + departed, at })) }, overpassAtlas('node_modules/.cache/timeline'));
  if (!drawn) {
    failed = true;
    console.error(`${name}: 道がつながりません。via を直してください（線は前のまま）`);
    continue;
  }
  geometry.coordinates = drawn.path;
  properties.km ??= round(drawn.km);
  if (drawn.flight) properties.flight = drawn.flight;
  // 本当の航跡ではないと後で分かるように、借りた便を残す
  delete properties.borrowed;
  if (drawn.borrowed) properties.borrowed = drawn.borrowed;
  console.log(`${name}: 記録 ${properties.km}km / 道なり ${drawn.km.toFixed(1)}km / 直線 ${distance(via[0]!, via.at(-1)!).toFixed(1)}km / via との最大のずれ ${drawn.off.toFixed(2)}km / ${drawn.path.length}点${drawn.how && ` / ${drawn.how}`}`);
}
writeFileSync(file, format(features));
if (failed) process.exit(1);
