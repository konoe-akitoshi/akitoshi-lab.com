import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { loadDefaultJapaneseParser } from 'budoux';
import satori, { type Font } from 'satori';
import sharp from 'sharp';
import { templateOf, type Post } from './posts';

export const OG_SIZE = { width: 1200, height: 630 };

const PADDING = 72;
const TITLE_WIDTH = OG_SIZE.width - PADDING * 2;
const LINE_HEIGHT = 1.28;
/**
 * 上下の位置は、題名の行数によらず固定する。
 * X が下の端（517px から下）に記事の題名を重ねるので、それより上に収める
 */
const TITLE_CENTER = 246;
const SITE_NAME_CENTER = 466;
/** 正方形に切り抜かれても、7文字までの題名が欠けない大きさから始める */
const TITLE_SIZES = [88, 76, 68, 58];

// 記事ページの紙面と題名の色に合わせる
const color = { page: '#ffffff', title: '#111827' };

type Style = Record<string, string | number>;
type Node = { type: string; props: Record<string, unknown> };

const box = (style: Style, ...children: (Node | string)[]): Node => ({
  type: 'div',
  props: { style: { display: 'flex', ...style }, children: children.length === 1 ? children[0] : children },
});

// 画像の中だけで使うフォント。ページには読み込まない
const require = createRequire(import.meta.url);
let fonts: Promise<Font[]> | undefined;
const loadFonts = () =>
  (fonts ??= Promise.all(
    ([400, 700] as const).flatMap((weight) =>
      ['latin', 'japanese'].map(async (name) => ({
        name,
        weight,
        style: 'normal' as const,
        data: await readFile(
          require.resolve(`@fontsource/zen-kaku-gothic-new/files/zen-kaku-gothic-new-${name}-${weight}-normal.woff`),
        ),
      })),
    ),
  ));

/** フォントにない絵文字は、四角く化けるので除く */
const withoutEmoji = (text: string) =>
  text.replace(/\p{Extended_Pictographic}[\p{Emoji_Modifier}\uFE0F\u200D]*/gu, '').trim();

const phraseParser = loadDefaultJapaneseParser();

/** 文字の幅の目安（全角を1とする） */
const widthOf = (text: string) => [...text].reduce((sum, char) => sum + (char.charCodeAt(0) < 256 ? 0.6 : 1), 0);

function countLines(phrases: string[], size: number) {
  let lines = 1;
  let x = 0;
  for (const phrase of phrases) {
    const width = widthOf(phrase) * size;
    if (x > 0 && x + width > TITLE_WIDTH) {
      lines++;
      x = 0;
    }
    x += width;
  }
  return lines;
}

/** 題名を文節で折り返し、maxLines に収まるいちばん大きい文字で組む。収まらなければ最後を「…」で切る */
function titleBlock(text: string, maxLines: number, textColor: string): Node {
  // 英単語の間の空白は、前の語に付けて残す
  const phrases = phraseParser.parse(withoutEmoji(text)).flatMap((phrase) => phrase.match(/\S+\s*|\s+/g) ?? []);
  const fits = (size: number) =>
    countLines(phrases, size) <= maxLines &&
    phrases.every((phrase) => widthOf(phrase) * size <= TITLE_WIDTH);
  const size = TITLE_SIZES.find(fits) ?? TITLE_SIZES[TITLE_SIZES.length - 1]!;

  let shown = phrases;
  if (countLines(phrases, size) > maxLines) {
    while (shown.length > 1 && countLines([...shown, '…'], size) > maxLines) shown = shown.slice(0, -1);
    shown = [...shown, '…'];
  }
  return box(
    { flexWrap: 'wrap', justifyContent: 'center', width: TITLE_WIDTH, fontSize: size, fontWeight: 700, lineHeight: LINE_HEIGHT, color: textColor },
    ...shown.map((phrase) => box({ whiteSpace: 'pre-wrap', maxWidth: TITLE_WIDTH }, phrase)),
  );
}

const dataUri = (type: string, data: Buffer) => `data:image/${type};base64,${data.toString('base64')}`;

let avatar: Promise<string> | undefined;
const loadAvatar = () =>
  (avatar ??= sharp(resolve('src/assets/img/avatar.webp'))
    .resize(160, 160)
    .png()
    .toBuffer()
    .then((data) => dataUri('png', data)));

/** 上下は決めた高さ、左右は中央に置く。左右を切り抜いて出す SNS でも、真ん中が残る */
const placed = (top: number, height: number, alignItems: string, child: Node): Node =>
  box({ position: 'absolute', top, left: 0, width: '100%', height, justifyContent: 'center', alignItems }, child);

/** アイコンとサイト名。題名の下に控えめに添える */
const siteName = (icon: string, textColor: string): Node =>
  placed(
    SITE_NAME_CENTER - 26,
    52,
    'center',
    box(
      { alignItems: 'center', gap: 16, fontSize: 32, letterSpacing: '0.03em', color: textColor },
      { type: 'img', props: { src: icon, width: 52, height: 52, style: { borderRadius: 52 } } },
      // 字の上に空きがあり、中央に揃えるとアイコンより下がって見える
      box({ marginTop: -5 }, 'Akitoshi Lab.'),
    ),
  );

/** 白い紙面に題名とサイト名だけ。題名は行が増えたら上下に同じだけ広がる */
const pageLayout = (title: string, icon: string): Node =>
  box(
    { position: 'relative', width: '100%', height: '100%', background: color.page },
    placed(0, TITLE_CENTER * 2, 'center', titleBlock(title, 3, color.title)),
    siteName(icon, color.title),
  );

/** 全面の写真。写真の上のほうを見せるため、題名は最後の行の高さを固定し、行が増えたら上に伸ばす */
const photoLayout = (title: string, icon: string, photo: string): Node =>
  box(
    { width: '100%', height: '100%', backgroundImage: `url(${photo})` },
    box(
      {
        position: 'relative',
        width: '100%',
        height: '100%',
        // 明るい写真でも白い文字が読めるよう、文字のある下だけ暗くする
        backgroundImage:
          'linear-gradient(to bottom, rgba(0,0,0,0) 10%, rgba(0,0,0,0.55) 45%, rgba(0,0,0,0.8) 100%)',
      },
      placed(0, SITE_NAME_CENTER - 54, 'flex-end', titleBlock(title, 2, '#ffffff')),
      siteName(icon, '#ffffff'),
    ),
  );

async function loadPhoto(post: Post): Promise<string | undefined> {
  const { cover } = (post.rendered?.metadata?.frontmatter ?? {}) as { cover?: string };
  if (!cover || !post.filePath) return undefined;
  const data = await sharp(resolve(dirname(post.filePath), cover))
    .rotate()
    .resize(OG_SIZE.width, OG_SIZE.height, { fit: 'cover' })
    .jpeg({ quality: 90 })
    .toBuffer();
  return dataUri('jpeg', data);
}

/** default の cover は作り込んだ絵として扱い、文字を重ねずそのまま使う */
export const usesCoverAsIs = (post: Post) => Boolean(post.data.cover) && templateOf(post) === 'default';

export async function renderOgImage(post: Post): Promise<Buffer> {
  const [icon, photo, fonts] = await Promise.all([loadAvatar(), loadPhoto(post), loadFonts()]);
  const { title } = post.data;
  const root = box(
    { width: '100%', height: '100%', fontFamily: 'latin, japanese' },
    photo ? photoLayout(title, icon, photo) : pageLayout(title, icon),
  );
  const svg = await satori(root as Parameters<typeof satori>[0], { ...OG_SIZE, fonts });
  return sharp(Buffer.from(svg)).jpeg({ quality: 88, chromaSubsampling: '4:4:4' }).toBuffer();
}
