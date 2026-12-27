import { getCollection, type CollectionEntry } from 'astro:content';
import { categories, type CategoryId, type TemplateName } from '../data/blog';

export type Post = CollectionEntry<'blog'>;

/** 1ページに並べる記事数 */
export const PAGE_SIZE = 12;

/** 記事がいつの話か。旅行記は行った日、ほかは公開日 */
export const dateOf = ({ data }: Post): Date => data.tripDate ?? data.pubDate;

/** 公開する記事を、いつの話かの新しい順に返す。下書きは開発サーバーでだけ見える */
export async function getPosts(): Promise<Post[]> {
  const posts = await getCollection('blog', ({ data }) => import.meta.env.DEV || !data.draft);
  return posts.sort((a, b) => dateOf(b).valueOf() - dateOf(a).valueOf());
}

/** 記事の指定 → カテゴリの標準 → default の順に決める */
export const templateOf = ({ data }: Post): TemplateName =>
  data.template ?? (data.category ? categories[data.category].template : 'default');

export const categoryUrl = (category: CategoryId) => `/blog/category/${category}/`;

/** 記事に付いているタグを、重複なしで返す */
export const tagsOf = (posts: Post[]) => [...new Set(posts.flatMap((post) => post.data.tags))];

export const tagUrl = (tag: string) => `/blog/tags/${encodeURIComponent(tag)}/`;

/** 2ページ目からはページ番号を付け、題名の重複を防ぐ */
export const pageTitle = (title: string, page: number) => (page > 1 ? `${title}（${page}ページ目）` : title);
