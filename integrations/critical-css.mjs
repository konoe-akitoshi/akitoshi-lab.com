import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Beasties from 'beasties';

/**
 * Critical CSS: 各ページで使う CSS だけを HTML に埋め込み、サイト共通の CSS は描画を止めずに後から読む。
 *
 * ページは必ず1つずつ処理する。beasties は要素の照合結果をモジュール内で使い回すため、
 * 並行して処理すると（@playform/inline がそう）別ページの結果が混ざり、必要な CSS が抜ける。
 */
export default function criticalCss() {
  return {
    name: 'critical-css',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        const root = fileURLToPath(dir);
        const beasties = new Beasties({
          path: root,
          // 読み込み後に media を切り替える方式。JS 無効でも <noscript> で読まれる
          preload: 'media',
          // 共通 CSS は全ページで共有するため、埋め込んだ分を抜き取らせない
          pruneSource: false,
          // 部品の <style> には、操作後に現れる要素（拡大表示やターミナルなど）の規則も入っているので削らせない
          reduceInlineStyles: false,
          // :where() の中で使われ、要素との照合から漏れるクラス
          allowRules: [/divide-/],
          logLevel: 'warn',
        });
        const pages = (await readdir(root, { recursive: true })).filter((file) => file.endsWith('.html'));
        for (const page of pages) {
          const path = join(root, page);
          await writeFile(path, await beasties.process(await readFile(path, 'utf8')));
        }
        logger.info(`${pages.length} pages`);
      },
    },
  };
}
