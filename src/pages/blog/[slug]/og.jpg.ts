import type { APIRoute, GetStaticPaths, InferGetStaticPropsType } from 'astro';
import { renderOgImage, usesCoverAsIs } from '../../../lib/og-image';
import { getPosts } from '../../../lib/posts';

export const getStaticPaths = (async () => {
  const posts = await getPosts();
  return posts.filter((post) => !usesCoverAsIs(post)).map((post) => ({ params: { slug: post.id }, props: { post } }));
}) satisfies GetStaticPaths;

export const GET: APIRoute<InferGetStaticPropsType<typeof getStaticPaths>> = async ({ props }) =>
  new Response(new Uint8Array(await renderOgImage(props.post)), { headers: { 'Content-Type': 'image/jpeg' } });
