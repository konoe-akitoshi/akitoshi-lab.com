// uno.config.ts
import { defineConfig, presetIcons, presetWind4 } from 'unocss'
import { colors } from '@unocss/preset-wind4/colors'
import { FileSystemIconLoader } from '@iconify/utils/lib/loader/node-loaders'

export default defineConfig({
  content: {
    pipeline: {
      include: [
        /\.(vue|svelte|[jt]sx|mdx?|astro|elm|php|phtml|html)($|\?)/,
        // src/data/*.ts にアイコンクラスを定義しているため
        'src/data/**/*.ts',
      ],
    },
  },
  presets: [
    presetWind4(),
    presetIcons({
      collections: {
        // サイト独自アイコン（src/icons/*.svg → i-lab-<name>）
        lab: FileSystemIconLoader('./src/icons'),
      },
      extraProperties: {
        'display': 'inline-block',
        'vertical-align': 'middle',
      },
    }),
  ],
  preflights: [
    {
      // ヘッダーの高さと、その下に少し空けて止める位置。目次、旅の地図、見出しへの移動はこれを使う
      getCSS: () => `
        :root { --header-height: 4.875rem; --below-header: calc(var(--header-height) + 1.25rem); }
        @media (min-width: 64rem) {
          :root { --header-height: 4rem; --below-header: calc(var(--header-height) + 2rem); }
        }
      `,
    },
    {
      // 日本語の組み方。字の幅や位置を見積もらず、ブラウザに任せる。対応していないブラウザでは今までの組み方になる。
      // 小さい「っ」などを行の頭に置かない、最後の行に1〜2文字だけ残さない。
      // 見出しは文節で折り返す
      getCSS: () => `
        body { line-break: strict; text-wrap: pretty; }
        h1, h2, h3, h4 { word-break: auto-phrase; text-wrap: balance; }
      `,
    },
  ],
  theme: {
    // 端末のフォントで表示する。既定の先頭の system-ui は、Windows で字の幅を詰めたメニュー用の書体になるので外し、
    // 欧文は OS の書体、日本語は本文用の書体を選ぶ（Apple の端末は -apple-system で両方決まる）。等幅は既定のまま
    font: {
      sans: '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,"Noto Sans JP","Yu Gothic Medium",Meiryo,sans-serif,"Apple Color Emoji","Segoe UI Emoji","Segoe UI Symbol","Noto Color Emoji"',
    },
    // 'theme(colors.gray.50)' のような文字列は変換されず、無効な CSS のまま出力される。値そのものを渡す
    colors: {
      background: colors.gray[50],
      text: colors.gray[900],
      primary: colors.blue[500],
      secondary: colors.gray[500],
      accent: colors.orange[500],
      // ヘッダーとフッターの地の色と、その上で選んだ所の色
      bar: { DEFAULT: '#181A1B', hover: '#232425' },
    },
  },
  shortcuts: {
    // ページの外側の余白。スマホでは上も左右と同じ幅にする（写真は四方がそろい、文字は行の中の空きの分だけ広く見える）。
    // 左右が大きく空く画面では、見出しと本文の間（mb-10）と同じだけ空ける
    'page': 'mx-auto p-5 sm:pt-10',
    'btn': 'inline-flex items-center justify-start gap-2 p-3 rounded-lg cursor-pointer transition-colors duration-300',
    'btn-primary': 'btn bg-primary text-white hover:bg-blue-600 active:bg-blue-700',
    'btn-secondary': 'btn bg-gray-600 text-white hover:bg-gray-700 active:bg-gray-800',
  },
})

