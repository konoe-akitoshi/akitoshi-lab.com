// 共有画像（OGP）に補助線を引いて、余白と配置を確かめる。画像の組み方を変えたら、線つきで見てから決める。
//
//   bun run dev を動かしたまま、別の端末で bun scripts/og-guides.ts <記事のフォルダ名...>
//
// 記事ごとに「そのまま」「線つき」「真ん中の正方形」の3枚を横に並べ、dist/og-guides.jpg に書く（コミットされない）。
// - 緑: 余白。紙の端からと、写真がないときに中身を収める正方形の内側
// - 青: 正方形の余白の内側を黄金比で分ける線
// - 赤: 同じ所に引いた黄金らせん
// 開発サーバーが別の場所なら DEV_URL で指定する。公開中の画像を見るなら DEV_URL=https://akitoshi-lab.com
import { mkdirSync } from 'node:fs';
import sharp from 'sharp';
import { GOLDEN, MARGIN, OG_SIZE, PAGE } from '../src/lib/og-layout';

const slugs = process.argv.slice(2);
const origin = process.env.DEV_URL ?? 'http://localhost:4321';
if (slugs.length === 0) {
  console.error('usage: bun scripts/og-guides.ts <記事のフォルダ名...>');
  process.exit(1);
}

const { width, height } = OG_SIZE;
const { left, size } = PAGE;
const near = size * (1 - GOLDEN);
const far = size * GOLDEN;

/** 幅1、高さ GOLDEN の長方形に収まるらせん。正方形を切り取りながら、四分円をつなぐ */
function spiral(turns = 7): string {
  let [x, y, w, h] = [0, 0, 1, GOLDEN];
  let path = `M0 ${GOLDEN}`;
  for (let i = 0; i < turns; i++) {
    const r = Math.min(w, h);
    // 左、上、右、下の順に正方形を切り取る
    const side = i % 4;
    const end = [[x + r, y], [x + w, y + r], [x + w - r, y + h], [x, y + h - r]][side]!;
    path += `A${r} ${r} 0 0 1 ${end[0]} ${end[1]}`;
    if (side === 0) x += r;
    if (side === 1) y += r;
    if (side % 2 === 0) w -= r;
    else h -= r;
  }
  return path;
}

const guides = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
  <path fill="#16a34a" fill-opacity="0.13" fill-rule="evenodd" d="M0 0H${width}V${height}H0ZM${left} ${MARGIN}V${MARGIN + size}H${left + size}V${MARGIN}Z"/>
  <rect x="${MARGIN}" y="${MARGIN}" width="${width - MARGIN * 2}" height="${height - MARGIN * 2}" fill="none" stroke="#16a34a" stroke-width="2"/>
  <path fill="none" stroke="#2563eb" stroke-width="2" stroke-dasharray="10 7" d="M${left + near} ${MARGIN}v${size}M${left} ${MARGIN + near}h${size}M${left} ${MARGIN + far}h${size}"/>
  <path fill="none" stroke="#dc2626" stroke-width="${2.5 / size}" transform="translate(${left} ${MARGIN + near}) scale(${size})" d="${spiral()}"/>
</svg>`);

const gap = 16;
const rows = await Promise.all(
  slugs.map(async (slug) => {
    const response = await fetch(`${origin}/blog/${slug}/og.jpg`);
    if (!response.ok) throw new Error(`${slug}: 画像を取れません（${response.status}）`);
    const image = Buffer.from(await response.arrayBuffer());
    return Promise.all([
      image,
      sharp(image).composite([{ input: guides }]).png().toBuffer(),
      sharp(image).extract({ left: (width - height) / 2, top: 0, width: height, height }).png().toBuffer(),
    ]);
  }),
);

mkdirSync('dist', { recursive: true });
const out = 'dist/og-guides.jpg';
await sharp({
  create: { width: width * 2 + height + gap * 4, height: rows.length * (height + gap) + gap, channels: 3, background: '#cbd5e1' },
})
  .composite(
    rows.flatMap((images, row) =>
      images.map((input, column) => ({ input, left: gap + column * (width + gap), top: gap + row * (height + gap) })),
    ),
  )
  .jpeg({ quality: 90 })
  .toFile(out);
console.log(out);
