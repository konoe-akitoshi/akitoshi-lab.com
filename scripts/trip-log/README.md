# trip-log

位置の記録（Google マップのタイムラインなど）から、旅のログを作る部品。人もAIも挟まず、実際の道、線路、航路、飛行機の航跡に沿った線と、地名を付ける。

このフォルダだけで動く。使うのは Node の標準の機能だけで（Bun でも動く）、外から足すものはない。ほかで使うときは、フォルダごと写す。

```ts
import { buildLog, readGoogle, toGeoJSON } from './trip-log';

const records = readGoogle(json, '2024-12-29T08:00', '2024-12-29T23:59');
const { legs, checks } = await buildLog(records, 'キャッシュのフォルダ');
const geojson = toGeoJSON(legs);
```

- `legs`: 移動。地名、時刻、手段、距離、線（`path`）を持つ
- `legs` の時刻は、時差の付いた現地の時刻。出発と到着で時差が違ってもよい。着いた場所の名前に決め手がなければ、ほかの候補を `candidates` に入れる
- `checks`: 記録だけでは決めきれなかったこと。人かAIが、あとで確かめる

1区間の線だけが要るときは `draw`、地名だけが要るときは `namePlaces` を使う。Google 以外の記録は、`google.ts` と同じように `Records` の形で返すものを足せば、あとは同じに動く。

| ファイル | すること |
|---|---|
| `google.ts` | タイムラインの書き出しを読む |
| `trip.ts` | 移動を組み立てる。列車をつなぐ、手段を直す、自宅を最寄りの駅に置き換える |
| `places.ts` | 地名を付ける |
| `route.ts` | 1区間の線を引く |
| `flight.ts` / `ferry.ts` | 飛行機の航跡 / 船の航路 |
| `runway.ts` | 空港の近くで途切れた航跡を、滑走路までつなぐ |
| `overpass.ts` | OpenStreetMap から取ってくる |

国や地域を決め打ちしていない。ただし、海の上を長く飛ぶ便は、地上の受信機に届かず航跡がないので、地球の上での最短の道（大圏）になる。

取ってきたものはキャッシュのフォルダに残し、次からはそれを使う。自宅の位置は外へ送らない。立ち寄った場所の位置は、地名と道を調べるために OpenStreetMap のサーバーへ送る。

線と地名を公開するときは、出典を書く: © OpenStreetMap contributors（ODbL）、飛行機は adsb.lol（ODbL）。
