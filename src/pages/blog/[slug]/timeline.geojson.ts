import type { APIRoute, GetStaticPaths, InferGetStaticPropsType } from 'astro';
import { getTimeline } from '../../../components/blog/timeline/data';
import { getPosts } from '../../../lib/posts';

// 旅のログの行程を、ほかの地図の道具や AI で使える標準の GeoJSON で配る。
// 記事のフォルダの timeline.geojson から、作る側の覚え書き（note、via）を除いたもの
export const getStaticPaths = (async () => {
  const posts = await Promise.all((await getPosts()).map(async (post) => ({ post, timeline: await getTimeline(post) })));
  return posts.flatMap(({ post, timeline }) => (timeline ? [{ params: { slug: post.id }, props: { post, timeline } }] : []));
}) satisfies GetStaticPaths;

export const GET: APIRoute<InferGetStaticPropsType<typeof getStaticPaths>> = ({ props: { post, timeline }, site }) =>
  Response.json({
    type: 'FeatureCollection',
    // ファイルだけを渡されても、何の行程か分かるように
    title: post.data.title,
    url: new URL(`/blog/${post.id}/`, site),
    features: [
      ...timeline.legs.map(({ path, ...properties }) => ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates: path } })),
      ...timeline.photos.map(({ alt, time, at }) => ({ type: 'Feature', properties: { photo: alt, time }, geometry: { type: 'Point', coordinates: at } })),
    ],
  }, { headers: { 'Content-Type': 'application/geo+json' } });
