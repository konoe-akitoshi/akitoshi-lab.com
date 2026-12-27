/** 記事ページの見せ方。実体は src/components/blog/templates/ */
export const templateNames = ['default', 'travel'] as const;
export type TemplateName = (typeof templateNames)[number];

interface Category {
  label: string;
  /** カテゴリ名の文字の色。ほかの所には使わない。白地で読めるよう、明度は 0.55 以下にする */
  color: string;
  /** このカテゴリの標準の見せ方。記事の frontmatter の template で上書きできる */
  template: TemplateName;
}

export const categories = {
  tech: { label: '技術', color: 'oklch(0.55 0.17 38)', template: 'default' },
  travel: { label: '旅行', color: 'oklch(0.47 0.09 240)', template: 'travel' },
  misc: { label: '雑記', color: 'oklch(0.5 0.1 150)', template: 'default' },
} satisfies Record<string, Category>;

export type CategoryId = keyof typeof categories;
export const categoryIds = Object.keys(categories) as [CategoryId, ...CategoryId[]];
