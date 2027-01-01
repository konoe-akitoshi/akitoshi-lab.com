import { resolve } from 'node:path';
import type { APIRoute } from 'astro';
import sharp from 'sharp';

/** 元の SVG は約800KB あるので、タブに出る大きさの画像にして送る */
export const GET: APIRoute = async () => {
  const image = await sharp(resolve('src/assets/img/favicon.svg')).resize(96, 96).png({ palette: true }).toBuffer();
  return new Response(new Uint8Array(image), { headers: { 'Content-Type': 'image/png' } });
};
