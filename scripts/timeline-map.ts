// 旅のログの地図を撮って、最初に見せる静止画にする。線や写真を変えたら撮り直す。
//
//   bun run dev を動かしたまま、別の端末で bun scripts/timeline-map.ts <記事のフォルダ名...>
//
// 記事のフォルダに timeline-map.webp（パソコン用）と timeline-map-narrow.webp（スマホ用）を書く。
// 開発サーバーが別の場所なら DEV_URL で指定する。Chrome を使う。いつもの場所になければ CHROME_PATH で指定する。
import { existsSync, writeFileSync } from 'node:fs';
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';

const slugs = process.argv.slice(2);
const origin = process.env.DEV_URL ?? 'http://localhost:4321';
if (slugs.length === 0) {
  console.error('usage: bun scripts/timeline-map.ts <記事のフォルダ名...>');
  process.exit(1);
}
const executablePath = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
].find((path) => path && existsSync(path));
if (!executablePath) throw new Error('Chrome が見つかりません。CHROME_PATH で場所を指定してください');

const sizes = [['timeline-map.webp', 1280], ['timeline-map-narrow.webp', 390]] as const;
const shoot = async (slug: string, name: string, width: number) => {
  // 裏に回ったタブでは地図の描画が止まるので、1枚ごとに別のブラウザで開く
  const browser = await puppeteer.launch({ executablePath, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: Number(width), height: 900, deviceScaleFactor: 2 });
    await page.goto(`${origin}/blog/${slug}/`, { waitUntil: 'load', timeout: 40_000 });
    // 触ろうとしたことにして、動く地図を読み込ませる
    await page.waitForSelector('[data-map]');
    await page.waitForFunction(() => {
      document.querySelector('[data-timeline]')!.dispatchEvent(new PointerEvent('pointerenter'));
      return document.querySelector('[data-map][data-ready]');
    }, { polling: 500, timeout: 40_000 });
    // ボタンと出典はページの側で重ねるので、画像には入れない
    await page.addStyleTag({ content: '.tools, .credit, astro-dev-toolbar { visibility: hidden !important } .map { border-radius: 0 !important }' });
    await page.waitForNetworkIdle({ idleTime: 500, timeout: 20_000 });
    const map = (await page.$('[data-map]'))!;
    return { file: `src/content/blog/${slug}/${name}`, image: await sharp(await map.screenshot()).webp({ quality: 80 }).toBuffer() };
  } finally {
    await browser.close();
  }
};

const shots = [];
for (const slug of slugs) shots.push(...(await Promise.all(sizes.map(([name, width]) => shoot(slug, name, width)))));
// 書き出すと開発サーバーがページを読み直し、撮っている途中のものが切れるので、最後にまとめて書く
for (const { file, image } of shots) {
  writeFileSync(file, image);
  console.log(`${file}: ${Math.round(image.length / 1024)}KB`);
}
