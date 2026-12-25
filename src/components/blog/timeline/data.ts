import type { ImageMetadata } from 'astro';
import { z } from 'astro/zod';
import type { Post } from '../../../lib/posts';
import { modeNames } from './modes';

// 行程のデータ。記事のフォルダに置いた timeline.geojson（GeoJSON、RFC 7946）を読む。
// 移動の1区間が LineString、写真1枚が Point。座標は GeoJSON の決まりで 経度, 緯度 の順
const place = z.string().refine((name) => name !== '？', '地名を「？」から書き換えてください');
/** 現地の時刻 */
const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
const position = z.tuple([z.number(), z.number()]);

const legFeature = z.object({
  type: z.literal('Feature'),
  properties: z.object({ from: place, to: place, start: localTime, end: localTime, mode: z.enum(modeNames), km: z.number() }),
  geometry: z.object({ type: z.literal('LineString'), coordinates: z.array(position).min(2) }),
});
const photoFeature = z.object({
  type: z.literal('Feature'),
  // photo は、記事の本文で使っている写真のファイル名
  properties: z.object({ photo: z.string(), time: localTime }),
  geometry: z.object({ type: z.literal('Point'), coordinates: position }),
});
const schema = z.object({
  type: z.literal('FeatureCollection'),
  features: z.array(z.union([legFeature, photoFeature])),
});

export type Position = z.infer<typeof position>;
export type Leg = z.infer<typeof legFeature>['properties'] & { path: Position[] };
export interface Photo {
  /** 本文の写真へ飛ぶための目印 */
  id: string;
  image: ImageMetadata;
  /** 本文に書いた説明 */
  alt: string;
  time: string;
  at: Position;
}
export interface TimelineData {
  legs: Leg[];
  photos: Photo[];
}

const files = import.meta.glob<string>('/src/content/blog/*/timeline.geojson', { query: '?raw', import: 'default' });
const images = import.meta.glob<ImageMetadata>('/src/content/blog/*/*.{jpg,jpeg,png,webp,avif}', { import: 'default' });

/** 記事の行程を返す。timeline.geojson がなければ undefined */
export async function getTimeline(post: Post): Promise<TimelineData | undefined> {
  const folder = `/src/content/blog/${post.id}`;
  const load = files[`${folder}/timeline.geojson`];
  if (!load) return undefined;
  const fail = (message: string) => new Error(`${folder}/timeline.geojson: ${message}`);

  const result = schema.safeParse(JSON.parse(await load()));
  if (!result.success) throw fail(z.prettifyError(result.error));

  // 説明は本文から取り、二重に書かずに済ませる
  const body = (post.body ?? '').replace(/<!--[\s\S]*?-->/g, '');
  const alts = new Map([...body.matchAll(/!\[([^\]]*)\]\(\.\/([^)\s]+)\)/g)].map(([, alt, file]) => [file!, alt!]));

  const legs: Leg[] = [];
  const photos: Photo[] = [];
  for (const feature of result.data.features) {
    if ('photo' in feature.properties) {
      const { photo, time } = feature.properties;
      const alt = alts.get(photo);
      const image = images[`${folder}/${photo}`];
      if (!alt || !image) throw fail(`写真「${photo}」が本文にないか、説明がありません`);
      photos.push({ id: `photo-${photo.replace(/\.\w+$/, '')}`, image: await image(), alt, time, at: feature.geometry.coordinates as Position });
    } else {
      legs.push({ ...feature.properties, path: feature.geometry.coordinates as Position[] });
    }
  }
  if (legs.length === 0) throw fail('移動の区間がありません');
  return { legs, photos: photos.sort((a, b) => a.time.localeCompare(b.time)) };
}

/** 目的地までの区間。地上で最後に着いた所を目的地とする */
export const goalOf = (legs: Leg[]): Leg => legs.findLast(({ mode }) => mode !== 'plane') ?? legs.at(-1)!;
