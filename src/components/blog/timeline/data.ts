import type { ImageMetadata } from 'astro';
import { z } from 'astro/zod';
import type { Post } from '../../../lib/posts';
import { modeNames } from './modes';

// 行程のデータ。記事のフォルダに置いた timeline.geojson（GeoJSON、RFC 7946）を読む。
// 移動の1区間が LineString、写真1枚が Point。座標は GeoJSON の決まりで 経度, 緯度 の順
/** 地名。Google マップで検索してその場所が出る、正式な名前で書く */
const place = z.string().refine((name) => name !== '？', '地名を「？」から書き換えてください');
/** 現地の時刻 */
const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
const position = z.tuple([z.number(), z.number()]);

const legFeature = z.object({
  type: z.literal('Feature'),
  properties: z.strictObject({
    from: place,
    to: place,
    start: localTime,
    end: localTime,
    /** 出発と到着の時差。書いていなければ、どちらも日本 */
    zones: z.tuple([z.string(), z.string()]).optional(),
    /** 着いた場所の、ほかの候補。scripts/timeline.ts が、決め手の弱いときに書く。確かめたら消す */
    candidates: z.array(z.string()).optional(),
    mode: z.enum(modeNames),
    km: z.number(),
    /** 飛行機の便名（無線の呼び出し名。JL585 便なら JAL585）。scripts/timeline-route.ts が、合う便を見つけると書く */
    flight: z.string().optional(),
    /** その日の航跡がそろわず、別の日の便の航跡を借りて線を引いたときの、その便。scripts/timeline-route.ts が書く */
    borrowed: z.strictObject({ flight: z.string(), date: z.string() }).optional(),
    /** 通った所。線（geometry）は、ここから scripts/timeline-route.ts で引く */
    via: z.array(position).min(2).optional(),
    /** 船の上のスマホの記録（時刻, 経度, 緯度）。外れた点も残してあり、scripts/timeline-route.ts が選んで使う */
    track: z.array(z.tuple([localTime, z.number(), z.number()])).optional(),
    /** 直した理由など、作る側の覚え書き。画面には出さない */
    note: z.string().optional(),
  }),
  geometry: z.object({ type: z.literal('LineString'), coordinates: z.array(position).min(2) }),
});
const photoFeature = z.object({
  type: z.literal('Feature'),
  properties: z.strictObject({
    /** 記事の本文で使っている写真のファイル名 */
    photo: z.string(),
    /** 撮った時刻。分からなければ書かない */
    time: localTime.optional(),
    /** 近くの写真とまとまったとき、一番上に見せる */
    cover: z.boolean().optional(),
    /** 地図に置く場所を変えたいときだけ書く。撮った場所（geometry）は元のまま残す */
    place: position.optional(),
    note: z.string().optional(),
  }),
  geometry: z.object({ type: z.literal('Point'), coordinates: position }),
});
export type Position = z.infer<typeof position>;
export type Leg = Omit<z.infer<typeof legFeature>['properties'], 'via' | 'track' | 'note' | 'zones' | 'candidates'> & { path: Position[] };
export interface Photo {
  image: ImageMetadata;
  /** 本文に書いた説明 */
  alt: string;
  time?: string;
  cover: boolean;
  at: Position;
}
export interface TimelineData {
  legs: Leg[];
  /** timeline.geojson に書いた順。時刻の順に書く */
  photos: Photo[];
  /** 最初に見せる静止画。scripts/timeline-map.ts で撮る。まだなければ、動く地図を最初から出す */
  still?: { wide: ImageMetadata; narrow: ImageMetadata };
}

const files = import.meta.glob<string>('/src/content/blog/*/timeline.geojson', { query: '?raw', import: 'default' });
const images = import.meta.glob<ImageMetadata>('/src/content/blog/*/*.{jpg,jpeg,png,webp,avif}', { import: 'default' });

/** 記事の行程を返す。timeline.geojson がなければ undefined */
export async function getTimeline(post: Post): Promise<TimelineData | undefined> {
  const folder = `/src/content/blog/${post.id}`;
  const load = files[`${folder}/timeline.geojson`];
  if (!load) return undefined;
  const fail = (message: string) => new Error(`${folder}/timeline.geojson: ${message}`);

  /** どの区間の、どの項目が違うのかを示して止める */
  const check = <T extends z.ZodType>(schema: T, feature: any, i: number): z.infer<T> => {
    const result = schema.safeParse(feature);
    if (result.success) return result.data;
    const { photo, from, to } = feature.properties ?? {};
    throw fail(`${i + 1}番目（${photo ?? `${from}→${to}`}）\n${z.prettifyError(result.error)}`);
  };

  // 説明は本文から取り、二重に書かずに済ませる
  const body = (post.body ?? '').replace(/<!--[\s\S]*?-->/g, '');
  const alts = new Map([...body.matchAll(/!\[([^\]]*)\]\(\.\/([^)\s]+)\)/g)].map(([, alt, file]) => [file!, alt!]));

  const legs: Leg[] = [];
  const photos: Photo[] = [];
  for (const [i, feature] of JSON.parse(await load()).features.entries()) {
    if (feature.geometry?.type === 'Point') {
      const { properties: { photo, time, cover = false, place: moved }, geometry } = check(photoFeature, feature, i);
      const alt = alts.get(photo);
      const image = images[`${folder}/${photo}`];
      if (!alt || !image) throw fail(`写真「${photo}」が本文にないか、説明がありません`);
      photos.push({ image: await image(), alt, time, cover, at: moved ?? geometry.coordinates });
    } else {
      const { properties: { via: _via, track: _track, note: _note, zones: _zones, candidates: _candidates, ...leg }, geometry } = check(legFeature, feature, i);
      legs.push({ ...leg, path: geometry.coordinates });
    }
  }
  if (legs.length === 0) throw fail('移動の区間がありません');

  const [wide, narrow] = await Promise.all(['timeline-map.webp', 'timeline-map-narrow.webp'].map((name) => images[`${folder}/${name}`]?.()));
  return { legs, photos, still: wide && narrow ? { wide, narrow } : undefined };
}
