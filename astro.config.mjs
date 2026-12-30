// astro.config.mjs
import { defineConfig } from 'astro/config';
import UnoCSS from '@unocss/astro';
import sitemap from "@astrojs/sitemap";
import svelte from '@astrojs/svelte';
import { satteri } from '@astrojs/markdown-satteri';
import { embeds, watchEmbeds } from './integrations/embeds.mjs';
import criticalCss from './integrations/critical-css.mjs';
import checkCss from './integrations/check-css.mjs';
import { EventEmitter } from 'node:events';

EventEmitter.defaultMaxListeners = 20;

// https://astro.build/config
export default defineConfig({
  site: "https://akitoshi-lab.com",
  integrations: [
    UnoCSS(),
    // 検索に載せないページ
    sitemap({ filter: (page) => !new URL(page).pathname.startsWith('/lab/') }),
    svelte(),
    watchEmbeds(),
    // ビルド後の HTML を処理するので最後に置く
    criticalCss(),
    checkCss(),
  ],
  markdown: {
    processor: satteri({ hastPlugins: [embeds()] }),
  },
  // 旧ブログ（blog.akitoshi-lab.com/posts/<ID>）から移した記事。外部に残るリンクを新しい URL へ送る
  redirects: {
    '/posts/40994157-b89f-45e7-940a-3dcd6588b5bb': '/blog/om-d-e-m1-lcd/',
    '/posts/9f599b4a-512d-4857-bf6e-01ea6f5d48df': '/blog/honzawa-onsen-1/',
    '/posts/c0e4de26-f09d-4424-9bf2-def0465a1ad8': '/blog/sei-no-6-jikan-2024/',
    '/posts/a1f6e84d-a040-4fb0-945a-c63b22e1d32a': '/blog/soya-2024-day1/',
    '/posts/d76d5506-6acc-4020-b256-ff13cfb37e7c': '/blog/r720xd-fan-control/',
    '/posts/0b4daa90-8fb0-4bab-bbb8-4cb679a7d2eb': '/blog/deep-kyoto/',
    '/posts/802fd39a-2f52-429d-a0c9-4208a33d7e1b': '/blog/viva-la-vida/',
  },
  // Cloudflare は Worker を通る経路への先読みを 503 で拒否するため、無駄な通信を出さない
  prefetch: false,
  // Astro 7 の既定 'jsx' はインライン要素間の空白を消すため、従来の圧縮方法を維持する
  compressHTML: true,
  build: {
    // 404 が Cloudflare に残った /_astro/ を避けるため、既定から変えている
    assets: '_build',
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