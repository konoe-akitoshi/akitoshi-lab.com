# akitoshi-lab.com

佐伯 明俊（Akitoshi Saeki）のポートフォリオサイト。<https://akitoshi-lab.com/>

- [Astro](https://astro.build/)（静的サイト生成）/ [Svelte](https://svelte.dev/)（動きのある部品）/ [UnoCSS](https://unocss.dev/) / TypeScript
- パッケージ管理は [Bun](https://bun.sh/) のみ（npm / pnpm は使わない）

## 開発

| コマンド | 内容 |
| :-- | :-- |
| `bun install` | 依存関係のインストール |
| `bun run dev` | 開発サーバー（<http://localhost:4321>） |
| `bun run build` | 型チェックと本番ビルド（`dist/`） |
| `bun run preview` | ビルド結果の確認 |
| `node --test cloudflare/failover-worker/worker.test.mjs` | 退避用 Worker のテスト |

## 構成

| 場所 | 内容 |
| :-- | :-- |
| `src/pages/` | ページ。名刺の QR コードは `/links` を開く |
| `src/content/works/`, `src/content/awards/` | 作品・受賞の記事（Markdown、項目の定義は `src/content.config.ts`） |
| `src/content/blog/` | ブログの記事（Markdown）。書き方は[ブログ](#ブログ) |
| `src/data/` | SNS・経歴・訪問記録・ギャラリーなどのデータ |
| `src/components/`, `src/components/svelte/` | 部品 |
| `src/icons/` | 独自アイコン（`i-lab-<name>`）。[README](src/icons/README.md) |
| `src/assets/img/` | ビルド時に最適化する画像。写真は `gallery/` に置くだけで、ギャラリーとトップの背景の候補（開くたびに7枚を選ぶ）に載る |
| `sws.toml` | 配信サーバー（static-web-server）のキャッシュ設定 |
| `cloudflare/failover-worker/` | 自宅サーバー停止時に Vercel へ切り替える Worker。[README](cloudflare/failover-worker/README.md) |

## ブログ

`src/content/blog/<URLになる英語の名前>/index.md` を作ると `/blog/<名前>/` に載る。名前は小文字の英数字とハイフンだけ（ほかの文字はビルドで止まる）。公開後は変えない。変えるときは `astro.config.mjs` の `redirects` で古い URL から転送する。`markdown-sample` をコピーして始めるとよい（下書きなので本番には出ない。`bun run dev` で見られる）。

```yaml
title: "題名"
description: "一覧・検索結果・RSS に出る説明。最初の一文が一覧に出る"
pubDate: 2026-12-24
updatedDate: 2026-12-25        # 任意。中身を大きく直したときだけ書く（誤字直しでは書かない）
tripDate: 2024-12-29           # 任意。旅行記の行った日。一覧の日付と並び順が、公開日でなくこれになる
tripEndDate: 2024-12-31        # 任意。何日かの旅を1本に書いたときの最後の日
category: tech                 # 任意。種類は src/data/blog.ts
template: default              # 任意。カテゴリの標準の見せ方を、この記事だけ変える
tags: ["Network", "Astro"]     # 任意。/blog/tags/<タグ>/ ができる
cover: "./cover.jpg"           # 任意。付けると一覧・記事・共有画像に出る
draft: true                    # 任意。本番に出さない
```

- **カテゴリ**は記事の分類（1記事に1つ）、**テンプレート**は見せ方。カテゴリごとの標準のテンプレートは `src/data/blog.ts` で決め、記事の `template` で上書きできる。
  - `default`: 標準の見せ方
  - `travel`: `default` に、本文の前の行程を足したもの。共有画像の組み方も変わる。`travel-sample` が見本
  - 増やすときは `src/components/blog/templates/` に部品を足し、`src/data/blog.ts` と `src/pages/blog/[slug].astro` に登録する
- **表紙（`cover`）**は、付けた記事だけに出る。一覧の写真と、記事の題名の上の写真になる。付けなければ、一覧では写真の枠に `description` の最初の一文が入り、記事には何も出ない。
- 本文の見出しは `##` から始める（`#` は題名が使う）。`##` と `###` が目次になる。
- 本文の改行は、書いたとおりに改行して表示する（`article.css` の `white-space: pre-line`）。行末の空白2つは要らない（付けると二重に改行される）。
- 画像は記事と同じフォルダに置き、`![説明](./photo.jpg)` と書く。**幅は1600px以下に縮めてから置く。** Markdown の画像には `sizes` を指定できず、広い画面では元の大きさの版が読み込まれるため（`cover` はどの大きさでもよい）。
- 画像を空行なしで続けて書くと、横に並ぶ（スマホでも）。切り抜かないので、縦長どうし・横長どうしを2枚ずつ並べる。画像と同じ段落に文は書かない。引用の中に1枚だけ置くと、小さく出る（`> ![説明](./photo.jpg)`。画像は縮めずに置く）。
- 本文の写真は、押すと大きく開く。スマホでは2本の指で拡大でき、横に払うと次の写真、触れば本文に戻る。書くときにすることはない（リンクにした写真 `[![説明](./photo.jpg)](URL)` はリンクのまま）。操作は [PhotoSwipe](https://photoswipe.com/) に任せ、写真に触れるまで読み込まない。実体は `src/components/blog/ArticleBody.astro`。
- 下書きのページは本番に出ないが、使った画像の元ファイルは出力に入る（Astro の仕様）。見せたくない写真は、公開するまで置かない。位置情報（EXIF）も消しておく。
- 記法は Astro 標準の Markdown（表・脚注・タスクリスト・コードの色付け）。独自の変換は、次の埋め込みカードだけ。折りたたみは `<details>` を直接書く。
- **埋め込みカード**は、前後を空けて URL だけを1行に書くと出る。書いたら `bun scripts/embeds.ts` で題名と画像を取り、`src/data/embeds.json` と `src/assets/embeds/` をコミットする（ビルド中は外へ読みに行かないので、相手のサイトが止まっても公開できる）。YouTube は押すとその場で再生し、X は荷札に本文を出し、画面に来る手前で X の公式の埋め込み（写真も出る）に替える。投稿が消えていれば荷札のまま残る。取れなかった URL と、`[文字](URL)`・文中・箇条書きの URL は、ふつうのリンクのまま。題名は `embeds.json` を直接直してよい。取り直すときは `bun scripts/embeds.ts <URL>`（`--all` で全部。直した題名も取り直される）。札の日付は、最後に中身を確かめた日。元の投稿や記事が消されたら、`embeds.json` と画像からも消す。変換は `integrations/embeds.mjs`、見た目は `src/styles/embeds.css`。
- **共有画像（OGP）**は、ビルド時に記事ごとに作る。下の「共有画像」を参照。
- **旅のログ**は、記事のフォルダに `timeline.geojson`（標準の GeoJSON。移動の1区間が1本の線、写真1枚が1つの点）を置くと、本文の前に地図と時刻の並びで出る（`travel` テンプレートだけ。なければ何も出ない）。
  - 2段階で作る。1段目（地名、手段、線の補正）は `scripts/timeline.ts` だけでできる。2段目（本文や写真との突き合わせ）は、文章と写真ができてから AI に「ログを仕上げて」と頼む。手順は `.claude/skills/trip-log/SKILL.md`。
  - 道具は、記録からログを作る `scripts/timeline.ts`、写真の時刻と場所 `timeline-photos.ts`、実際の道に沿った線 `timeline-route.ts`（道、線路、船の航路は OpenStreetMap で、船は記録のうち船らしく動いた点に合わせてずらす。飛行機はその日の航跡を adsb.lol から探し、そろっていなければ最近の同じ区間の便の航跡を借りる）、静止画 `timeline-map.ts`。
  - **Google の書き出しファイルは自宅も入っているのでリポジトリに置かない。** ほかの移動は短いものも全部、記録の位置のまま載せる。自宅や個人の家は、最寄りの駅で始めるか終える。写真は、撮った位置のまま地図に載る（自宅や個人の家で撮ったものは載せない）。置く所だけ変えたいときは `place` に書く。
  - 地名は、その名前で Google マップを開くリンクになる（URL は書かない）。だから、検索してその場所が出る正式な名前で書く。右下のボタン（`TimelineShare.astro`）は、AI やほかの地図の道具に渡せる GeoJSON を端末の共有で書き出す。共有のないブラウザーでは保存になる（`note` と `via` は除く）。
  - 補正の部品は `scripts/trip-log/`。サイトのことを知らないので、フォルダごと写せばほかでも使える。使い方はその中の `README.md`。
  - 最初は静止画（`timeline-map.webp` と `timeline-map-narrow.webp`）だけを出し、触ろうとしたときに動く地図（MapLibre と OpenFreeMap）を読み込む。線や写真を変えたら、静止画も撮り直す。
  - 部品は `src/components/blog/timeline/`。読み込み `data.ts`、時刻の並び `itinerary.ts` / `TimelineItinerary.astro` / `TimelineRows.astro`（旅を1本の線にし、日付は線の途中に置く。その旅の中で小さな移動が続く所は1行に畳む）、静止画と見た目 `TimelineMap.astro`、動く地図 `live/`（写真 `photos.ts`、拡大表示 `viewer.ts`）、手段の色 `modes.ts`。
- 本文の見た目は `src/styles/article.css`。RSS は `/rss.xml`。

### 共有画像（OGP）

ビルド時に、記事（`/blog/<名前>/og.jpg`）とタグのページ（`/blog/tags/<タグ>/og.jpg`）ごとに作る。実体は `src/lib/og-image.ts`、寸法は `src/lib/og-layout.ts`。

| | `cover` あり | `cover` なし |
|---|---|---|
| 旅行記（`travel`） | 全面の写真。題名とサイト名を左右の中央に | 白い紙面に、題名とサイト名を左右の中央に |
| ほかの記事（`default`） | 全面の写真。題名は左下の色の帯、サイト名は右上の黒い札 | 真ん中の正方形に、題名、タグ、文章、カテゴリ |
| タグ | 記事の写真を最大12枚敷き詰める | 白い紙面に、タグの名前 |

- **ほかの記事は、岩波文庫のカバーを参考にしている。** 強いのは題名の帯だけにし、ほかは細く小さくする。帯の色は記事のフォルダ名から決まるので、共有した後で変わらない。
- **写真がないとき**は、題名の帯を上の端、タグをすぐ下、カテゴリを左下の隅に置き、`description` の最初の一文を、余白の内側を黄金比で分ける線から始める。正方形に切り抜かれても、欠けるのはサイト名だけになる。サイト名は画像全体の右下の隅に、アイコンごと90度倒して小さく置く。
- **題名は省略せず、行を増やす。** 文字の大きさは題名の長さで変えない（中央に置く組み方だけは、入る大きさまで下げる）。
- **角と下の端に注意する。** X は画像の角を丸く切り、左下から記事の題名を重ねる（517px から下）。角のものは端から離し、旅行記の題名は重なる所より上に固定する。
- **字の余白は `face()` で揃える。** 行の箱には字の上下の空きと最後の字間が入り、そのまま余白を足すと揃わない。`face()` は漢字の見た目の大きさちょうどの箱を返すので、余白はその外に足すだけでよい。場所ごとに数値を足し引きしない。
- **フォントは `src/lib/og-font.ts` で決める。** 画像の中だけで使い、ページには読み込まない。字の幅と漢字の位置は、ここでフォントのファイルから計算する。見積もりの数値を書かない。
- 描画に使う satori は `oklch()` を読めないので、色は sRGB に直して渡す。

組み方を変えるときは、`bun run dev` を動かしたまま `bun scripts/og-guides.ts <記事のフォルダ名...>` を使う。余白の枠、黄金比の線、らせんを重ねた画像と、正方形に切り抜いた画像が `dist/og-guides.jpg` に並ぶ。題名が短い記事、長い記事、タグが多い記事を一緒に見る。

公開した後も、X などは前の画像をしばらく覚えている。

## デプロイ

`master` に push すると自動で本番に出る。

1. GitHub Actions がビルドし、`master-<日時>-<sha>` のタグでイメージを ghcr.io に push
2. [infra](https://github.com/konoe-akitoshi/infra) リポジトリの Flux が新しいタグを検知し、`gitops/apps/website-talos` を書き換えて Kubernetes に反映

配信経路: 閲覧者 → Cloudflare（Worker）→ Cloudflare Tunnel → 自宅の Kubernetes → static-web-server

## 表示速度

「読み込みが終わる」より「まず内容が見える」を優先する。目安は FCP 1.8秒以内、LCP 2.5秒以内、HTML は圧縮後およそ 14KB 以内。

| 仕組み | 場所 |
| :-- | :-- |
| 各ページに必要な CSS だけを HTML に埋め込み、共通 CSS は後から読む | `beasties`（`integrations/critical-css.mjs`） |
| 画面サイズ別の画像をビルド時に生成 | `astro:assets` の `<Image>` / `getImage()` |
| 写真が届くまでのぼかし画像 | `src/lib/lqip.ts`（作ったものは `node_modules/.astro/lqip/` に残し、写真が変わるまで使い回す） |
| リンクに触れた時点で、次のページの HTML を取りに行く | `src/components/Head.astro` |
| 記事の、画面の外の描画を後回しにする | `content-visibility`（`src/styles/article.css`） |
| HTML は古い版を即座に返しつつ裏で更新 | `sws.toml` ＋ Cloudflare の Cache Rule |

変更するときの注意:

- **ページにフォントを配らない。** 端末のフォントで表示し、指定は `uno.config.ts` の `theme.font` だけに書く。Google Fonts を HTML から読むと、Cloudflare Fonts が約280KBの `@font-face` を全ページに埋め込む。`system-ui` は、Windows で字の幅を詰めたメニュー用の書体（Yu Gothic UI）になるので使わない。
- **字の幅を見積もって寸法を決めない。** 端末ごとにフォントが違うので、幅はブラウザに測らせる（旅のログの列が例）。行の折り返しは `uno.config.ts` の `line-break` / `text-wrap` / `word-break` に任せる。
- **`<Image>` には `sizes` を付ける。** 実際の表示幅を書かないと、全幅表示とみなされて大きすぎる画像が選ばれる。
- **`priority` は最初に見える画像1枚だけ。** それ以外は遅延読み込みのままにする。
- **内容を `opacity: 0` から出す演出や、読み込み完了まで隠す処理を入れない。**
- **Astro の `prefetch` は無効のままにする。** Cloudflare が Worker を通る経路への先読みを 503 で拒否する（`Cf-Speculation-Refused`）。代わりに `Head.astro` の短いスクリプトが、リンクに触れた時点で HTML を普通に取りに行く。
- **ページの移動に `<ClientRouter />` を使わない。** 切り替わりの動きは CSS の `@view-transition` で付ける。ページごとに読み直されるので、スクリプトは `astro:page-load` を待たずにそのまま書く。
- **アイコンを足すときは、対応する `@iconify-json/<集合名>` も追加する。** 入っていないとエラーにならず、アイコンだけ消える。
- **UnoCSS の設定（`uno.config.ts`）は `presetWind4` のキー名で書く。** 古いキー（`fontFamily` など）はエラーにならず無視される。色は `theme(...)` の文字列でなく値を渡す。変換されない指定が CSS に残ると、`integrations/check-css.mjs` がビルドを止める。
- **UnoCSS の `per-module` モードは使わない。** CSS は減るが、クラスの優先順位が崩れて全ページのレイアウトがずれる。
- **`integrations/critical-css.mjs` の処理を並行化したり、`pruneSource` / `reduceInlineStyles` の `false` を外したりしない。** 必要な CSS が抜ける（理由はファイル内のコメント）。
- **CSS やビルド設定を変えたら、初期表示も確認する。** DevTools の Network request blocking で `/_build/*.css` を遮断し、それでもレイアウトが崩れないことを見る。拡大表示・タブ・ターミナルなど、操作後に現れる部分も確認する。

### 計測

3G 相当で、変更前と比べる。Chrome DevTools の Network で「3G」、Performance で CPU 4x slowdown を選び、キャッシュを無効にして再読み込みする。スマホの確認には Android エミュレーターの Chrome を使い、`chrome://inspect` から同じ制限をかける（エミュレーターの `-netspeed` は Wi-Fi 側の通信に効かない）。

2026年12月の改善時に本番で測った値（スマホ相当の Chrome、1.6Mbps / 遅延150ms、CPU 4x、5回の中央値。HTML のキャッシュは未設定）:

| ページ | FCP | LCP |
| :-- | :-- | :-- |
| `/links` | 1.9 → 1.0秒 | 3.8 → 1.3秒 |
| `/` | 1.8 → 0.7秒 | 1.8 → 0.7秒 |
| `/about` | 1.5 → 0.9秒 | 3.7 → 1.3秒 |
| `/works` | 1.5 → 1.0秒 | 5.8 → 3.4秒 |
| `/gallery` | 1.3 → 0.7秒 | 1.3 → 3.0秒（以前は写真が透明から現れるため LCP に数えられていなかった） |

## 既知の課題

- 日本からのアクセスが Cloudflare の米国西海岸の拠点に入ることがある（`curl https://akitoshi-lab.com/cdn-cgi/trace` の `colo` で確認できる）。HTML を Cloudflare にキャッシュさせると影響が減る。手順は [Worker の README](cloudflare/failover-worker/README.md#html-caching)。
- フッターの `/copyright/` `/disclaimer/` `/privacy/` `/inquiry/` はページがなく 404 になる。
- TypeScript は `@astrojs/check` と `@astrojs/svelte` が 7 に対応するまで 6 系に留める。

© 2022 Akitoshi Saeki
