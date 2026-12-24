import { defineCollection } from 'astro:content';
import { z } from 'astro/zod';
import { glob } from 'astro/loaders';
import { categoryIds, templateNames } from './data/blog';

const works = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/works' }),
  schema: z.object({
    title: z.string(),
    author: z.string(),
    date: z.string(),
    thumbnail: z.string().optional(),
    description: z.string().optional(),
  }),
});

const awards = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/awards' }),
  schema: z.object({
    title: z.string(),
    author: z.string(),
    date: z.string(),
  }),
});

const blog = defineCollection({
  loader: glob({
    pattern: '**/*.md',
    base: './src/content/blog',
    // 標準の変換は記号を取り除くため、「C#」と「C」が同じ URL になり片方が黙って消える。使える文字を絞って防ぐ
    generateId: ({ entry }) => {
      const id = entry.replace(/(\/index)?\.md$/, '');
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) {
        throw new Error(`ブログのフォルダ名「${id}」は使えません。小文字の英数字とハイフンだけにしてください（例: my-first-post）`);
      }
      return id;
    },
  }),
  schema: ({ image }) =>
    z.object({
      title: z.string(),
      description: z.string(),
      pubDate: z.coerce.date(),
      updatedDate: z.coerce.date().optional(),
      category: z.enum(categoryIds).optional(),
      // 省略するとカテゴリの標準の見せ方になる
      template: z.enum(templateNames).optional(),
      // タグは URL とフォルダ名になる（/blog/tags/<tag>/）。これらの記号が入るとページが開けない
      tags: z
        .array(z.string().regex(/^[^/\\#?%:*"<>|]+$/, 'タグに / \\ # ? % : * " < > | は使えません（例: C# は CSharp）'))
        .default([]),
      cover: image().optional(),
      draft: z.boolean().default(false),
    }),
});

// 旅行記の行程。記事のフォルダに timeline.json を置くと、本文の前に地図と行程が出る。
// scripts/timeline.ts で作る
const place = z.string().refine((name) => name !== '？', '地名を「？」から書き換えてください');
const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
const timelines = defineCollection({
  loader: glob({
    pattern: '*/timeline.json',
    base: './src/content/blog',
    generateId: ({ entry }) => entry.replace(/\/timeline\.json$/, ''),
  }),
  schema: z.object({
    legs: z
      .array(
        z.object({
          from: place,
          to: place,
          // 現地の時刻
          start: localTime,
          end: localTime,
          mode: z.enum(['walk', 'bike', 'train', 'bus', 'car', 'ship', 'plane']),
          km: z.number(),
          /** 緯度, 経度 */
          path: z.array(z.tuple([z.number(), z.number()])).min(2),
        }),
      )
      .min(1),
  }),
});

export const collections = { works, awards, blog, timelines };
