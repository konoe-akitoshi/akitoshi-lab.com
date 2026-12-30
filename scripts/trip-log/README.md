# trip-log

位置の記録（Google マップのタイムラインなど）から、旅のログを作る部品。人もAIも挟まず、実際の道、線路、航路、飛行機の航跡に沿った線と、地名を付ける。

このフォルダだけで動く。ほかで使うときは、フォルダごと写す。ブラウザでも動き、[補正を試すページ](https://akitoshi-lab.com/lab/trip-log/)（`src/components/trip-log/`）で使っている。

```ts
import { buildLog, openGoogle, toGeoJSON } from './trip-log';
import { overpassAtlas } from './trip-log/overpass';

const records = openGoogle(json)('2024-12-29T08:00', '2024-12-29T23:59');
const { legs, checks } = await buildLog(records, overpassAtlas('キャッシュのフォルダ'));
const geojson = toGeoJSON(legs);
```

- `legs`: 移動。地名、時刻、手段、距離、線（`path`）を持つ
- `legs` の時刻は、時差の付いた現地の時刻。出発と到着で時差が違ってもよい。着いた場所の名前に決め手がなければ、ほかの候補を `candidates` に入れる
- `checks`: 記録だけでは決めきれなかったこと。人かAIが、あとで確かめる

1区間の線だけが要るときは `draw`、地名だけが要るときは `namePlaces` を使う。Google 以外の記録は、`google.ts` と同じように `Records` の形で返すものを足せば、あとは同じに動く。`cars` には、旅の前後も含めた車の移動を入れる。バイクのように、バスと間違えないものは入れない（車を元の所へ戻したかで、運転かどうかを見分ける）。

| ファイル | すること |
|---|---|
| `google.ts` | タイムラインの書き出し（Android と iPhone）を読む |
| `trip.ts` | 移動を組み立てる。列車をつなぐ、手段を直す、自宅を最寄りの駅に置き換える |
| `places.ts` | 地名を付ける |
| `route.ts` | 1区間の線を引く |
| `flight.ts` / `ferry.ts` | 飛行機の航跡 / 船の航路 |
| `usual.ts` | 飛行機のいつもの道。同じ区間を飛んだ便から1つ選ぶ |
| `runway.ts` | 空港の近くで途切れた航跡を、滑走路までつなぐ |
| `atlas.ts` | 補正に使う地図の形 |
| `overpass.ts` / `tiles.ts` | 地図の取り方。検索サーバー / 地図タイル |
| `grid.ts` | 近くの道だけをすぐに取り出すためのマス目 |

国や地域を決め打ちしていない。ただし、海の上を長く飛ぶ便は、地上の受信機に届かず航跡がないので、地球の上での最短の道（大圏）になる。その場合も、両端は滑走路の向きに合わせる。

## 地図の取り方

| | `overpassAtlas(cache)` | `tileAtlas(一覧)` |
|---|---|---|
| 使う所 | 手元で、記事のログを作るとき | ブラウザで、大勢が使うとき |
| 元 | OpenStreetMap を検索するサーバー（Overpass）。無料の借り物で、続けて使うと断られる | 地図の絵のためのタイル（OpenFreeMap）。固定のファイルを配るだけで、混みにくい |
| 飛行機 | その日のその便の航跡。なければ、最近の同じ区間の便 | 同じ区間を飛んだ、別の日の便。航跡の配布元が、ブラウザから直接読ませていないので、`bun scripts/flight-routes.ts <日付>` で作った一覧から選ぶ |
| 地名 | 空港の通称（羽田空港）や店の支店名が付く | 正式な名前だけ（東京国際空港） |
| 外へ伝わる位置 | 立ち寄った所の位置 | どのタイル（一番細かくて約2km 四方）を見たか |
| 足すもの | なし（Node か Bun の標準の機能） | `@mapbox/vector-tile` と `pbf` |

旅行記8本（75区間）で、線が人の直した版と 0.3km 未満でそろうのは、タイルで59区間。どちらでも自宅の位置は外へ送らない。

線と地名を公開するときは、出典を書く: © OpenStreetMap contributors（ODbL）、飛行機は adsb.lol（ODbL）。
