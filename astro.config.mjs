// astro.config.mjs
import { defineConfig } from 'astro/config';
import UnoCSS from '@unocss/astro';
import sitemap from "@astrojs/sitemap";
import svelte from '@astrojs/svelte';
import inline from '@playform/inline';
import { EventEmitter } from 'node:events';

EventEmitter.defaultMaxListeners = 20;

// https://astro.build/config
export default defineConfig({
  site: "https://akitoshi-lab.com",
  integrations: [
    UnoCSS(),
    sitemap(),
    svelte(),
    // Critical CSS: 各ページで使う CSS だけを HTML に埋め込み、サイト共通の CSS は描画を止めずに後から読む。
    // ビルド後の HTML を処理するので最後に置く
    // pruneSource: 共通 CSS は全ページで共有するため、埋め込んだ分を抜き取らせない
    inline({ Beasties: { pruneSource: false }, Logger: 1 }),
  ],
  // 画面に見えているリンク先を先読みし、ページ移動を待たせない
  prefetch: { prefetchAll: true, defaultStrategy: 'viewport' },
  // Astro 7 の既定 'jsx' はインライン要素間の空白を消すため、従来の圧縮方法を維持する
  compressHTML: true,
  build: {
    assets: '_astro',
  },
  vite: {
    build: {
      // 対象ブラウザを Vite 標準の Baseline に揃える（Safari 向けの -webkit- 接頭辞などが残る）
      target: 'baseline-widely-available',
    },
  },
  image: {
    quality: 80,
    responsiveStyles: true,
    layout: 'constrained',
    breakpoints: [640, 750, 828, 1080, 1280],
  },
});