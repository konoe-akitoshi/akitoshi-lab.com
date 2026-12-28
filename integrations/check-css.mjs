import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * UnoCSS は、変換できない指定をエラーにせず、そのまま CSS に出す。
 * ブラウザはそれを黙って無視するため（背景が透明になる、装飾が消えるなど）、残っていたらビルドを止める。
 */
const UNRESOLVED = /--at-apply|@apply\b[^;}]*|\btheme\([^)]*\)/g;

export default function checkCss() {
  return {
    name: 'check-css',
    hooks: {
      'astro:build:done': async ({ dir }) => {
        const root = fileURLToPath(dir);
        const found = new Map();
        for (const file of await readdir(root, { recursive: true })) {
          if (!/\.(css|html)$/.test(file)) continue;
          const text = await readFile(join(root, file), 'utf8');
          // 記事の本文に書いたコードは対象にしない
          const css = file.endsWith('.css') ? [text] : [...text.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
          for (const [match] of css.join('\n').matchAll(UNRESOLVED)) found.set(match, file);
        }
        if (found.size > 0) {
          const list = [...found].map(([match, file]) => `  ${match}  (${file})`).join('\n');
          throw new Error(`変換されていない CSS が残っています:\n${list}`);
        }
      },
    },
  };
}
