// 記事の中の「URLだけの行」をカードに変える、Markdown（Sätteri）の変換。
// 出す情報は scripts/embeds.ts が src/data/embeds.json に保存したものだけで、ビルド中は外へ読みに行かない。
// 保存されていない URL と、[文字](URL)・文中・箇条書きの URL は、ふつうのリンクのまま残す
import { readFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * @typedef {{ type: 'link', title: string, checked: string, icon?: string, image?: string }
 *   | { type: 'post', author: string, handle: string, date: string, text: string, icon?: string }
 *   | { type: 'youtube', id: string, start?: number, title: string, author: string, image?: string }} Embed
 */

const root = new URL('../', import.meta.url);
const dataFile = new URL('src/data/embeds.json', root);

const h = (tagName, properties, ...children) => ({
  type: 'element',
  tagName,
  properties,
  children: children.filter(Boolean).map((child) => (typeof child === 'string' ? { type: 'text', value: child } : child)),
});

/** 画像を Astro の最適化に載せる。Markdown の画像と違い、sizes も指定できる */
function image(name, size, ctx) {
  if (!name) return undefined;
  const src = relative(dirname(fileURLToPath(ctx.fileURL)), fileURLToPath(new URL(`src/assets/embeds/${name}`, root))).replaceAll('\\', '/');
  ctx.data.astro.localImagePaths.add(src);
  return h('img', { src, alt: '', ...size });
}

// 小さいので大きさ違いは作らない。リンクの多い記事で HTML が膨らむのも防ぐ
// 表示する大きさは CSS で決める
const iconSize = { layout: 'none', width: '48', height: '48' };

const cards = {
  // 荷札。実物と同じく、宛先（サイト）と日付（中身を確かめた日）を載せる
  link: (url, { title, checked, icon, image: name }, ctx) =>
    h('a', { href: url, className: ['embed-link'] },
      h('span', { className: ['embed-tag'] },
        image(name, { width: '320', height: '180', sizes: '(min-width: 640px) 176px, 112px' }, ctx),
        h('span', { className: ['embed-text'] },
          h('span', { className: ['embed-title'] }, title),
          h('span', { className: ['embed-source'] },
            h('span', {}, image(icon, iconSize, ctx), new URL(url).hostname.replace(/^www\./, '')),
            h('time', { datetime: checked }, `${checked.replaceAll('-', '.')} 確認`),
          ),
        ),
      ),
    ),

  // 切符の案。使うときは上の link と入れ替え、embeds.css の「切符の案」も戻す。発と着を載せ、触れると半券が切れる
  // link: (url, { title, icon, image: name }, ctx) =>
  //   h('a', { href: url, className: ['embed-link'] },
  //     h('span', { className: ['embed-ticket'] },
  //       image(name, { width: '320', height: '180', sizes: '(min-width: 640px) 176px, 112px' }, ctx),
  //       h('span', { className: ['embed-text'] },
  //         h('span', { className: ['embed-title'] }, title),
  //         h('span', { className: ['embed-source'] },
  //           h('span', { className: ['embed-from'] }, 'akitoshi-lab.com'), ` → ${new URL(url).hostname.replace(/^www\./, '')}`,
  //         ),
  //       ),
  //     ),
  //     h('span', { className: ['embed-stub'] }, image(icon, { width: '28', height: '28', sizes: '28px' }, ctx)),
  //   ),

  // 投稿も荷札。写真の代わりに本文を載せ、差出人と投稿した日を書く。
  // 画面に来る前に EmbedPlayer.astro が X の埋め込みに替えるので、これが見えるのは替えられなかったとき
  post: (url, { author, handle, date, text, icon }, ctx) =>
    h('blockquote', { className: ['embed-link', 'embed-post'], cite: url },
      h('div', { className: ['embed-tag'] },
        h('div', { className: ['embed-text'] },
          h('p', {}, text),
          h('div', { className: ['embed-source'] },
            // リンクは ::after で札の全体に広げる
            h('span', {}, image(icon, iconSize, ctx), h('a', { href: url, 'data-tweet': url.match(/status\/(\d+)/)[1] }, `${author} ${handle}`)),
            h('time', { datetime: date }, date.replaceAll('-', '.')),
          ),
        ),
      ),
    ),

  // 押すと src/components/blog/EmbedPlayer.astro が再生画面に替える。JavaScript がなければ YouTube へのリンクになる
  youtube: (url, { id, start, title, author, image: name }, ctx) =>
    h('figure', { className: ['embed-video'] },
      h('a', { href: url, 'data-youtube': id, 'data-start': start, 'data-title': title, 'aria-label': `動画を再生: ${title}` },
        image(name, { width: '1280', height: '720', sizes: '(min-width: 1024px) 672px, calc(100vw - 40px)' }, ctx),
      ),
      h('figcaption', { className: ['embed-source'] }, `${title}（${author} / YouTube）`),
    ),
};

/** 開発サーバーで、情報を取り直したらすぐ記事に出す */
export const watchEmbeds = () => ({
  name: 'watch-embeds',
  hooks: { 'astro:config:setup': ({ addWatchFile }) => addWatchFile(dataFile) },
});

export function embeds() {
  const saved = readFileSync(dataFile, 'utf8');
  const data = JSON.parse(saved);
  return {
    name: 'embeds',
    // 設定の一部として持たせる。情報かこの変換が変わると、Astro が設定の変更とみなして記事を変換し直す
    saved,
    source: readFileSync(new URL(import.meta.url), 'utf8'),
    element: {
      filter: ['p'],
      visit(node, ctx) {
        const [link] = node.children;
        if (node.children.length !== 1 || link.type !== 'element' || link.tagName !== 'a') return;
        const url = link.properties.href;
        const embed = data[url];
        if (!embed || ctx.textContent(link) !== url) return;
        return cards[embed.type](url, embed, ctx);
      },
    },
  };
}
