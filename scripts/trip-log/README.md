# trip-log

位置の記録（Google マップのタイムラインなど）から、旅のログを作る部品。人もAIも挟まず、実際の道、線路、航路、飛行機の航跡に沿った線と、地名を付ける。

このフォルダだけで動く。ほかで使うときは、フォルダごと写す。ブラウザでも動き、[補正を試すページ](https://akitoshi-lab.com/lab/trip-log/)（`src/components/trip-log/`）で使っている。

```ts
import { buildLog, hideHomes, openGoogle, toGeoJSON } from './trip-log';
import { overpassAtlas } from './trip-log/overpass';

const records = openGoogle(json)('2024-12-29T08:00', '2024-12-29T23:59');
const atlas = overpassAtlas('キャッシュのフォルダ', records.homes);
const log = await buildLog(records, atlas);
const geojson = toGeoJSON(log.legs); // 自宅も入っている
const open = toGeoJSON((await hideHomes(log, records.homes, atlas)).legs); // 公開するとき
```

- `legs`: 移動。地名、時刻、手段、距離、線（`path`）を持つ
- `legs` の時刻は、時差の付いた現地の時刻。出発と到着で時差が違ってもよい。着いた場所の名前に決め手がなければ、ほかの候補を `candidates` に入れる
- `legs` の `path` は、分からない所も道をたどった1本の線。`parts` は、それを `basis`（`record`: 記録に沿う、`guess`: 推測、`unknown`: 分からないので直線）で分けたもの。人が確かめずに見せるときは、`parts` を使い、見た目で区別する（保存は `partsToGeoJSON`）
- `checks`: 記録だけでは決めきれなかったこと。人かAIが、あとで確かめる

1区間の線だけが要るときは `draw`、地名だけが要るときは `namePlaces` を使う。Google 以外の記録は、`google.ts` と同じように `Records` の形で返すものを足せば、あとは同じに動く。`cars` には、旅の前後も含めた車の移動を入れる。バイクのように、バスと間違えないものは入れない（車を元の所へ戻したかで、運転かどうかを見分ける）。

| ファイル | すること |
|---|---|
| `google.ts` | タイムラインの書き出し（Android と iPhone）を読む |
| `trip.ts` | 全体の流れ。名前と線を付けて1つのログにする。自宅も記録のまま入る |
| `basis.ts` | 線のうち、記録に裏付けのある所、推測、分からない所を分ける |
| `homes.ts` | 公開する前に、できたログの自宅を最寄りの駅に置き換える |
| `moves.ts` | 記録の滞在と移動を、つじつまの合う並びに直す。抜けを補う、混ざった移動を分ける、列車をつなぐ。地図は使わない |
| `modes.ts` | 手段を決める。バスか車か、抜けた所は何で動いたか |
| `places.ts` | 地名を付ける |
| `route.ts` | 1区間の線を引く |
| `network.ts` / `search.ts` | 道や線路のつながり / その上で一番よい通り方を探す |
| `flight.ts` / `ferry.ts` | 飛行機の航跡 / 船の航路 |
| `runway.ts` | 空港の近くで途切れた航跡を、滑走路までつなぐ |
| `atlas.ts` | 補正に使う地図の形 |
| `overpass.ts` / `tiles.ts` | 地図の取り方。検索サーバー / 地図タイル |
| `grid.ts` | 近くの道だけをすぐに取り出すためのマス目 |

国や地域を決め打ちしていない。ただし、海の上を長く飛ぶ便は、地上の受信機に届かず航跡がないので、地球の上での最短の道（大圏）になる。その場合も、両端は滑走路の向きに合わせる。

## 地図の取り方

| | `overpassAtlas(cache)` | `tileAtlas()` |
|---|---|---|
| 使う所 | 手元で、記事のログを作るとき | ブラウザで、大勢が使うとき |
| 元 | OpenStreetMap を検索するサーバー（Overpass）。無料の借り物で、続けて使うと断られる | 地図の絵のためのタイル（OpenFreeMap）。固定のファイルを配るだけで、混みにくい |
| 飛行機 | その日のその便の航跡。なければ、最近の同じ区間の便 | 最短の道で結び、両端を滑走路の向きに合わせる。航跡の配布元が、ブラウザから直接読ませていない |
| 地名（なければ「〇〇付近」） | 空港の通称（羽田空港）や店の支店名が付く | 正式な名前だけ（東京国際空港） |
| 外へ伝わる位置 | 立ち寄った所と、車やバスで通った記録の点の位置。`homes` に渡した自宅のまわりは、約2km 四方のどこか | どのタイル（一番細かくて約2km 四方）を見たか |
| 足すもの | なし（Node か Bun の標準の機能） | `@mapbox/vector-tile` と `pbf` |

旅行記8本（75区間）で、線が人の直した版と 0.3km 未満でそろうのは、タイルで57区間。どちらも、自宅の正確な位置は外へ送らない。

線と地名を公開するときは、出典を書く: © OpenStreetMap contributors（ODbL）、飛行機は adsb.lol（ODbL）。
