/**
 * 記事の中の「URLだけの行」を集め、カードに出す情報を src/data/embeds.json と src/assets/embeds/ に保存する。
 * 使い方: bun scripts/embeds.ts [取り直すURL... | --all]
 * --all は全部を取り直す。開けなかったものは前の内容と日付のまま残るので、リンク切れ探しにも使える
 * 保存済みの URL は読みに行かない。開けなかった URL は保存せず、記事ではふつうのリンクになる
 */
import { glob, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import type { Embed } from '../integrations/embeds.mjs';

const DATA = 'src/data/embeds.json';
const IMAGES = 'src/assets/embeds';

const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—' };
const decode = (text: string) =>
  text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, dec, hex, name) =>
    dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : (entities[name.toLowerCase()] ?? all));
const oneLine = (text: string) => decode(text).replace(/\s+/g, ' ').trim();

async function get(url: string | URL) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(15_000),
    headers: { 'user-agent': 'Mozilla/5.0 (compatible; link-preview)', 'accept-language': 'ja' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

/** カードで使う大きさに縮めて保存し、ファイル名を返す。画像がなくてもカードは出せるので、失敗は無視する */
async function saveImage(url: string, sources: (string | URL)[], width: number): Promise<string | undefined> {
  for (const source of sources) {
    try {
      const name = `${createHash('sha256').update(url).digest('hex').slice(0, 12)}.webp`;
      const data = await (await get(source)).arrayBuffer();
      await sharp(data).resize(width, Math.round((width * 9) / 16), { fit: 'cover' }).webp({ quality: 80 }).toFile(`${IMAGES}/${name}`);
      return name;
    } catch {}
  }
}

/** ファビコン。ページに書かれたものを使い、sharp で読めない .ico なら PNG で返す Google のものにする（送るのはホスト名だけ） */
async function saveIcon(html: string, page: string): Promise<string | undefined> {
  const { hostname } = new URL(page);
  const hrefs = [...html.matchAll(/<link[^>]*rel=["'][^"']*icon["'][^>]*>/gi)].flatMap(([tag]) => tag.match(/href=["']([^"']+)/i)?.[1] ?? []);
  for (const source of [...hrefs.map((href) => new URL(decode(href), page)), `https://www.google.com/s2/favicons?sz=64&domain=${hostname}`]) {
    try {
      const name = `icon-${hostname}.webp`;
      const data = await (await get(source)).arrayBuffer();
      await sharp(data).resize(48, 48, { fit: 'contain', background: '#0000' }).webp({ lossless: true }).toFile(`${IMAGES}/${name}`);
      return name;
    } catch {}
  }
}

async function youtube(url: string, id: string): Promise<Embed> {
  const info = (await (await get(`https://www.youtube.com/oembed?format=json&url=https://youtu.be/${id}`)).json()) as { title: string; author_name: string };
  const image = await saveImage(url, ['maxresdefault', 'hqdefault'].map((size) => `https://i.ytimg.com/vi/${id}/${size}.jpg`), 1280);
  const start = parseInt(new URL(url).searchParams.get('t') ?? '') || undefined;
  return { type: 'youtube', id, start, title: info.title, author: info.author_name, image };
}

async function post(url: string): Promise<Embed> {
  const info = (await (await get(`https://publish.x.com/oembed?omit_script=1&lang=ja&url=${encodeURIComponent(url)}`)).json()) as { html: string; author_name: string; author_url: string };
  const [, body = ''] = info.html.match(/<p[^>]*>(.*?)<\/p>/s) ?? [];
  // 埋め込みの日付は世界時なので、日本の早朝の投稿が前日になる。投稿の ID に入っている時刻から、日本の日付を出す
  const id = BigInt(url.match(/\/status\/(\d+)/)![1]!);
  const date = new Date(Number((id >> 22n) + 1288834974657n)).toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });
  const text = decode(body.replace(/<a[^>]*>pic\.twitter\.com[^<]*<\/a>/g, '').replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '')).trim();
  return { type: 'post', author: info.author_name, handle: `@${info.author_url.split('/').pop()}`, date, text, icon: await saveIcon('', url) };
}

async function link(url: string): Promise<Embed> {
  const res = await get(url);
  const bytes = Buffer.from(await res.arrayBuffer());
  const charset = `${res.headers.get('content-type')} ${bytes.toString('latin1', 0, 4096)}`.match(/charset=["']?([\w-]+)/i)?.[1] ?? 'utf-8';
  const html = new TextDecoder(charset).decode(bytes);
  const meta = (name: string) => {
    const tag = html.match(new RegExp(`<meta[^>]*(?:property|name)=["']${name}["'][^>]*>`, 'i'))?.[0];
    return oneLine(tag?.match(/content=(["'])(.*?)\1/is)?.[2] ?? '');
  };
  const page = meta('og:title') || oneLine(html.match(/<title[^>]*>(.*?)<\/title>/is)?.[1] ?? '');
  // 「ホーム」だけではどこか分からないので、サイト名にする
  const title = /^(ホーム|トップ|トップページ|home|top)$/i.test(page) ? meta('og:site_name') || page : page;
  if (!title) throw new Error('題名がない');
  const source = meta('og:image');
  const [icon, image] = await Promise.all([
    saveIcon(html, res.url),
    source ? saveImage(url, [new URL(source, res.url)], 480) : undefined,
  ]);
  // 札に出す、中身を確かめた日（この PC の日付）
  const checked = new Date().toLocaleDateString('sv-SE');
  return { type: 'link', title, checked, icon, image };
}

function load(url: string) {
  const { hostname, pathname, searchParams } = new URL(url);
  const host = hostname.replace(/^(www|m)\./, '');
  const video = host === 'youtu.be' ? pathname.slice(1) : host === 'youtube.com' ? (searchParams.get('v') ?? pathname.match(/^\/(?:shorts|live)\/([^/]+)/)?.[1]) : undefined;
  if (video) return youtube(url, video);
  if (/^(x|twitter)\.com$/.test(host) && /\/status\/\d+/.test(pathname)) return post(url);
  return link(url);
}

const again = process.argv.slice(2);
const saved: Record<string, Embed> = JSON.parse(await readFile(DATA, 'utf8').catch(() => '{}'));
const urls = new Set<string>();
for await (const file of glob('src/content/blog/**/*.md')) {
  for (const [, url] of (await readFile(file, 'utf8')).matchAll(/^(https?:\/\/\S+)[ \t]*$/gm)) urls.add(url!);
}

await mkdir(IMAGES, { recursive: true });
await Promise.all(
  [...urls].filter((url) => !saved[url] || again.includes(url) || again.includes('--all')).map(async (url) => {
    try {
      saved[url] = await load(url);
      console.log('保存', url);
    } catch (error) {
      console.log('開けない', url, error instanceof Error ? error.message : error);
    }
  }),
);
const sorted = Object.fromEntries(Object.entries(saved).filter(([url]) => urls.has(url)).sort(([a], [b]) => (a < b ? -1 : 1)));
await writeFile(DATA, `${JSON.stringify(sorted, null, 2)}\n`);
