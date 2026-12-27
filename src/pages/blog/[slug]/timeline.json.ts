import type { APIRoute, GetStaticPaths, InferGetStaticPropsType } from 'astro';
import { getImage } from 'astro:assets';
import { getTimeline } from '../../../components/blog/timeline/data';
import type { LiveData } from '../../../components/blog/timeline/live/shared';
import { getPosts } from '../../../lib/posts';

// 旅のログの、動く地図のデータ。地図に触ろうとしたときだけ読まれる
export const getStaticPaths = (async () => {
  const posts = await Promise.all((await getPosts()).map(async (post) => ({ post, timeline: await getTimeline(post) })));
  return posts.flatMap(({ post, timeline }) => (timeline ? [{ params: { slug: post.id }, props: { timeline } }] : []));
}) satisfies GetStaticPaths;

export const GET: APIRoute<InferGetStaticPropsType<typeof getStaticPaths>> = async ({ props: { timeline } }) => {
  const photos = await Promise.all(
    timeline.photos.map(async ({ image, ...photo }) => {
      const [thumb, full] = await Promise.all([
        getImage({ src: image, width: 120, height: 120, fit: 'cover', position: 'attention', format: 'webp', quality: 66, layout: 'none' }),
        getImage({ src: image, width: Math.min(1080, image.width), format: 'webp', layout: 'none' }),
      ]);
      return { ...photo, thumb: thumb.src, src: full.src };
    }),
  );
  return Response.json({ legs: timeline.legs, photos } satisfies LiveData);
};
