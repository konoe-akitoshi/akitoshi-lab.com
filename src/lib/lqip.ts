import { join } from 'node:path';
import sharp from 'sharp';

/**
 * 写真が届くまで敷いておく、ごく小さなぼかし画像（200バイト前後）を data URI で返す。
 * HTML に埋め込むため、追加の通信なしで最初の描画から色と構図が見える。
 * @param path プロジェクトルートからのパス（import.meta.glob のキーをそのまま渡せる）
 */
export async function lqip(path: string): Promise<string> {
  const buffer = await sharp(join(process.cwd(), path)).resize({ width: 20 }).webp({ quality: 40 }).toBuffer();
  return `data:image/webp;base64,${buffer.toString('base64')}`;
}
