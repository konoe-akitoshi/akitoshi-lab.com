import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { config } from '../settings/site-settings';
import { getPosts } from '../lib/posts';

export async function GET(context: APIContext) {
  const posts = await getPosts();
  return rss({
    title: 'Akitoshi Lab. Blog',
    description: config.siteDescription,
    site: context.site!,
    customData: '<language>ja</language>',
    items: posts.map(({ id, data }) => ({
      title: data.title,
      description: data.description,
      pubDate: data.pubDate,
      categories: data.tags,
      link: `/blog/${id}/`,
    })),
  });
}
