// 写真の元ファイルから、撮った時刻と場所を読み、timeline.geojson に足す形で出す。
//
//   bun scripts/timeline-photos.ts <写真...>
//
// 記事に置く写真は位置情報を消してあるので、消す前の元ファイルを渡す。場所は撮った位置のまま（約1m）出す。
// photo は元のファイル名のままなので、本文で使う名前に書き換えてから貼る。自宅や個人の家で撮ったものは貼らない。
import exifr from 'exifr';
import { basename } from 'node:path';

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('usage: bun scripts/timeline-photos.ts <写真...>');
  process.exit(1);
}

for (const file of files) {
  // 時刻は撮った土地のもの。変換させず、書いてあるとおりに読む
  const [tags, gps] = await Promise.all([exifr.parse(file, { pick: ['DateTimeOriginal'], reviveValues: false }), exifr.gps(file)]).catch(() => []);
  const time = tags?.DateTimeOriginal?.replace(/^(\d+):(\d+):(\d+) (\d+:\d+).*$/, '$1-$2-$3T$4');
  if (!time || !gps) {
    console.error(`${basename(file)}: ${time ? `${time}、場所の記録なし` : '時刻の記録なし'}`);
    continue;
  }
  const at = [gps.longitude, gps.latitude].map((n) => Number(n.toFixed(5)));
  console.log(JSON.stringify({ type: 'Feature', properties: { photo: basename(file), time }, geometry: { type: 'Point', coordinates: at } }));
}
