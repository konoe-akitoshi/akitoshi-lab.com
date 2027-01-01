// Google マップのタイムラインの書き出し（タイムライン.json）から、旅のログを作る。
//
//   bun scripts/timeline.ts <タイムライン.json> <開始> <終了> <記事のフォルダ名>
//   例: bun scripts/timeline.ts ~/タイムライン.json 2024-12-29T08:00 2024-12-29T23:59 soya-2024-day1
//
// 期間の中の移動を、短いものも含めて全部、地名と線の付いた timeline.geojson にする。自宅は最寄りの駅に置き換える。
// 記録だけでは決めきれなかったことは「確かめること」として画面に出す。続きの手順は .claude/skills/trip-log/SKILL.md
// もうある timeline.geojson は、人が直した所を消さないよう、書き換えない。記事の名前を省くと、画面に出すだけにする。
// 元のファイルには自宅も入っているので、リポジトリには置かない
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { buildLog, hideHomes, openGoogle, toGeoJSON } from './trip-log';
import { overpassAtlas } from './trip-log/overpass';

const [file, from, to, slug] = process.argv.slice(2);
if (!file || !from || !to) {
  console.error('usage: bun scripts/timeline.ts <タイムライン.json> <開始> <終了> [記事のフォルダ名]');
  process.exit(1);
}
const output = slug && `src/content/blog/${slug}/timeline.geojson`;
if (output && existsSync(output)) {
  console.error(`${output} はもうあります。直した所を消さないよう、書き換えません`);
  process.exit(1);
}

const records = openGoogle(readFileSync(file, 'utf8'))(from, to);
const atlas = overpassAtlas('node_modules/.cache/timeline', records.homes);
// 記事に載せて公開するので、自宅を隠す
const { legs, checks } = await hideHomes(await buildLog(records, atlas), records.homes, atlas);
const text = toGeoJSON(legs);
if (output) writeFileSync(output, text);
else process.stdout.write(text);

for (const [i, { start, end, mode, km, from, to }] of legs.entries()) console.error(`${i} ${start.slice(5, 16)}〜${end.slice(11, 16)} ${mode} ${km}km ${from} → ${to}`);
console.error('\n確かめること');
for (const { leg, what } of checks) console.error(`- ${leg === undefined ? '' : `${leg}: `}${what}`);
