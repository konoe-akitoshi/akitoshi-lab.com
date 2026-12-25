import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { config } from '../settings/site-settings';
import { getPosts } from '../lib/posts';

export async function GET(context: APIContext) {
  // 購読者には新しく公開した順に届ける
  const posts = (await getPosts()).sort((a, b) => b.data.pubDate.valueOf() - a.data.pubDate.valueOf());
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
