import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cacheDir } from 'astro:config/server';
import sharp from 'sharp';

const WIDTH = 20;
const QUALITY = 40;
// Astro が変換済みの画像を残すのと同じ場所。CI も次のビルドへ引き継ぐ
const CACHE = new URL('lqip/', cacheDir);

/**
 * 写真が届くまで敷いておく、ごく小さなぼかし画像（200バイト前後）を data URI で返す。
 * HTML に埋め込むため、追加の通信なしで最初の描画から色と構図が見える。
 * 写真の中身と設定が同じなら、前に作ったものを使う。
 * @param path プロジェクトルートからのパス（import.meta.glob のキーをそのまま渡せる）
 */
export async function lqip(path: string): Promise<string> {
  const source = await readFile(join(process.cwd(), path));
  const key = createHash('sha256').update(`${WIDTH}:${QUALITY}:`).update(source).digest('hex');
  const cached = new URL(`${key}.webp`, CACHE);

  let buffer = await readFile(cached).catch(() => undefined);
  if (!buffer?.length) {
    buffer = await sharp(source).resize({ width: WIDTH }).webp({ quality: QUALITY }).toBuffer();
    await mkdir(CACHE, { recursive: true });
    await writeFile(cached, buffer);
  }
  return `data:image/webp;base64,${buffer.toString('base64')}`;
}
