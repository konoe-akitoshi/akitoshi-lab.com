import type { APIRoute, GetStaticPaths, InferGetStaticPropsType } from 'astro';
import { renderTagOgImage } from '../../../../lib/og-image';
import { getPosts, tagsOf } from '../../../../lib/posts';

export const getStaticPaths = (async () => {
  const posts = await getPosts();
  return tagsOf(posts).map((tag) => ({ params: { tag }, props: { tag, posts: posts.filter((post) => post.data.tags.includes(tag)) } }));
}) satisfies GetStaticPaths;

export const GET: APIRoute<InferGetStaticPropsType<typeof getStaticPaths>> = async ({ props }) =>
  new Response(new Uint8Array(await renderTagOgImage(props.tag, props.posts)), { headers: { 'Content-Type': 'image/jpeg' } });
