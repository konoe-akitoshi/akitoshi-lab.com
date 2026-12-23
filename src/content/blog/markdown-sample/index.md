---
title: "Markdownの書き方サンプル"
description: "記事で使える書き方の見本です。下書きなので公開されません。"
pubDate: 2026-12-24
category: tech
tags: ["Markdown", "Astro"]
draft: true
---

新しい記事を書くときは、このフォルダをコピーして名前を変えます。フォルダ名がそのままURLになります。

## 文章

段落は空行で区切ります。**太字**、~~取り消し~~、`コード`、[リンク](https://docs.astro.build/ja/guides/markdown-content/)が使えます。脚注も書けます[^1]。

> 引用はこのように表示されます。

### リスト

- 箇条書き
- 箇条書き
  - 入れ子

1. 手順
2. 手順

- [x] 終わった作業
- [ ] 残っている作業

## コード

言語名を書くと色が付きます。

```ts
export const greet = (name: string) => {
  return `Hello, ${name}. 長い行は折り返さず、コードの枠の中だけが横に動きます。`;
};
```

## 画像

記事と同じフォルダに画像を置き、`./photo.jpg` のように指定します。幅は1600px以下に縮めてから置きます。

![水辺に立つ白鳥](./photo.jpg)

## 表と折りたたみ

| 項目 | 必須 | 内容 |
| :-- | :-- | :-- |
| `title` | はい | 記事の題名 |
| `description` | はい | 一覧、検索結果、RSSに出る説明 |
| `pubDate` | はい | 公開日 |

<details>
<summary>折りたたみ</summary>

HTMLの `details` をそのまま書けます。中にもMarkdownを書けます。

</details>

[^1]: 脚注は記事の最後にまとまります。
