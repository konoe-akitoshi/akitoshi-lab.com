import type { ImageMetadata } from 'astro';
import { getImage } from 'astro:assets';
import { lqip } from '../lib/lqip';

// src/assets/img/gallery/ に写真を置くだけで、トップの背景とギャラリーの両方に載る。
// 画面サイズごとの縮小版はビルド時に Astro が作る
const files = import.meta.glob<ImageMetadata>('../assets/img/gallery/*.{avif,webp,jpg,jpeg,png}', {
  eager: true,
  import: 'default',
});

export interface Photo {
  title: string;
  src: string;
  srcset: string;
  /** 原寸のファイル（再エンコードなし） */
  original: string;
  placeholder: string;
  width: number;
  height: number;
}

/** 写真を並び順ランダムで返す（順番はビルドごとに変わる） */
export async function getPhotos(widths: number[], quality = 60): Promise<Photo[]> {
  const photos = await Promise.all(
    Object.entries(files).map(async ([path, image]) => {
      const optimized = await getImage({ src: image, widths, width: widths.at(-1), format: 'avif', quality, layout: 'none' });
      return {
        title: path.split('/').pop()!.replace(/\.\w+$/, ''),
        src: optimized.src,
        srcset: optimized.srcSet.attribute,
        original: image.src,
        placeholder: await lqip(path.replace('../', 'src/')),
        width: image.width,
        height: image.height,
      };
    }),
  );
  for (let i = photos.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [photos[i], photos[j]] = [photos[j], photos[i]];
  }
  return photos;
}

/** トップの背景の候補。文字の後ろに敷くので画質は控えめ。3840 は 4K の画面用 */
export const getBackgrounds = () => getPhotos([960, 1440, 1920, 2560, 3840], 45);
