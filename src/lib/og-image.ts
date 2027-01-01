import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { loadDefaultJapaneseParser } from 'budoux';
import satori, { type Font } from 'satori';
import sharp from 'sharp';
import { categories } from '../data/blog';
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

/**
 * 旅行記のほかの記事。岩波文庫のカバーが落ち着いて見える理由を借りて組む。強いのは題名の色の帯だけにし、
 * ほかは細く小さくする。文字の大きさは、題名の長さで変えない。
 * - 写真があれば、題名を左下に、サイト名を対角の右上に置く。サイト名は小さな黒い札に載せ、90度倒す
 * - なければ、横長の紙をいっぱいに使わず、真ん中の正方形（PAGE）に収める。題名の帯を上の端に置き、
 *   すぐ下にタグを詰めて積み、カテゴリを左下の隅に置く。文章は、正方形の余白の内側を黄金比で分ける
 *   縦の線と下の横の線から始める。サイト名は正方形に入れず、紙全体の右下の隅に小さく灰色で置く
 * どちらも紙の端から MARGIN だけ離す。X は画像の角を丸く切るので、端に付けない
 */
const MARGIN = 58;
const GOLDEN = 0.618;
/** 写真がないときに中身を収める、正方形の余白の内側 */
const PAGE = { size: OG_SIZE.height - MARGIN * 2, left: (OG_SIZE.width - OG_SIZE.height) / 2 + MARGIN };
/** 写真があるときのサイト名の札。height は倒したあとの幅になる */
const TAG = { size: 20, height: 44 };
/** 題名は省略しない。maxLines は、写真を隠しすぎず、文章にも重ならない行数 */
const TITLE = { maxLines: 4, letterSpacing: 0.03 };
/** 写真がないときの文章。題名の帯より目立たないよう、細い字を小さく、行間を広く組む */
const LEAD = { size: 22, maxLines: 5, gap: 0.9 };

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
    ([400, 500, 700] as const).flatMap((weight) =>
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

/** 文字の幅の目安（全角を1とする）。英数字は、フォントの平均の幅 */
const charWidth = (char: string) => (char === ' ' ? 0.28 : /[A-Z]/.test(char) ? 0.63 : char < '\u0100' ? 0.5 : 1);
const widthOf = (text: string) => [...text].reduce((sum, char) => sum + charWidth(char), 0);

/** 文節に分ける。英単語の間の空白は、前の語に付けて残す */
const phrasesOf = (text: string) =>
  phraseParser.parse(withoutEmoji(text)).flatMap((phrase) => phrase.match(/\S+\s*|\s+/g) ?? []);

function breakLines(phrases: string[], size: number, maxWidth = TITLE_WIDTH): string[] {
  const lines = [''];
  for (const phrase of phrases) {
    if (lines.at(-1) && widthOf(lines.at(-1) + phrase) * size > maxWidth) lines.push('');
    lines[lines.length - 1] += phrase;
  }
  return lines;
}

/** 最後の行だけ短く残らないよう、行数が増えない範囲で幅を詰めて折り返す */
function balancedLines(phrases: string[], size: number, maxWidth: number): string[] {
  let lines = breakLines(phrases, size, maxWidth);
  for (let width = maxWidth; width > size; width -= size / 2) {
    const narrower = breakLines(phrases, size, width);
    if (narrower.length > lines.length || narrower.some((line) => widthOf(line) * size > width)) break;
    lines = narrower;
  }
  return lines;
}

/** maxLines に収まらなければ、最後を「…」で切る */
function clamp(phrases: string[], size: number, maxLines: number, maxWidth = TITLE_WIDTH): string[] {
  if (breakLines(phrases, size, maxWidth).length <= maxLines) return phrases;
  let shown = phrases;
  while (shown.length > 1 && breakLines([...shown, '…'], size, maxWidth).length > maxLines) shown = shown.slice(0, -1);
  return [...shown, '…'];
}

/** 題名を文節で折り返し、maxLines に収まるいちばん大きい文字で組む。収まらなければ最後を「…」で切る */
function titleBlock(text: string, maxLines: number, textColor: string): Node {
  const phrases = phrasesOf(text);
  const fits = (size: number) =>
    breakLines(phrases, size).length <= maxLines &&
    phrases.every((phrase) => widthOf(phrase) * size <= TITLE_WIDTH);
  const size = TITLE_SIZES.find(fits) ?? TITLE_SIZES[TITLE_SIZES.length - 1]!;
  return box(
    { flexWrap: 'wrap', justifyContent: 'center', width: TITLE_WIDTH, fontSize: size, fontWeight: 700, lineHeight: LINE_HEIGHT, color: textColor },
    ...clamp(phrases, size, maxLines).map((phrase) => box({ whiteSpace: 'pre-wrap', maxWidth: TITLE_WIDTH }, phrase)),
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

/**
 * 帯の色。色相を記事ごとに散らし、どの色相でも黒い文字が読める明るさに揃える。
 * 共有した後の画像が変わらないよう、乱数でなく記事の名前から決める
 */
const bandColorOf = (id: string) =>
  `hsl(${createHash('sha256').update(id).digest().readUInt16BE() % 360}, 75%, 75%)`;

/** 題名を折り返す。maxWidth は帯の左右の余白を除いた幅 */
function titleLines(title: string, size: number, maxWidth: number): string[] {
  const width = maxWidth / (1 + TITLE.letterSpacing);
  return balancedLines(clamp(phrasesOf(title), size, TITLE.maxLines, width), size, width).map((line) => line.trimEnd());
}

/** 写真に載せる題名。行の頭を揃え、行の帯どうしはつなげる */
function photoTitle(title: string, background: string): Node {
  const size = 56;
  const side = 16;
  return box(
    { flexDirection: 'column', alignItems: 'flex-start', fontSize: size, fontWeight: 500, letterSpacing: `${TITLE.letterSpacing}em`, lineHeight: 1.2, color: color.title },
    ...titleLines(title, size, OG_SIZE.width - MARGIN * 2 - side * 2).map((line) =>
      box({ padding: `0 ${side}px 8px`, background, whiteSpace: 'pre' }, line),
    ),
  );
}

/**
 * 漢字の見た目の大きさちょうどの箱。行の上下の空きと、最後の字の後ろの字間を含まない。
 * 余白はこの箱の外に足すだけで、見た目どおりに揃う
 */
function face(text: string, size: number, spacing: number, style: Style = {}): Node {
  // 漢字の中心は、行の中心より 0.051em 下にある（フォントの ascent 1.16、descent 0.288、漢字の中心 0.385 から）
  const shift = size * 0.051;
  return box(
    { height: size, fontSize: size, lineHeight: 1, letterSpacing: `${spacing}em`, whiteSpace: 'pre', color: color.title, ...style },
    box({ position: 'relative', top: -shift, marginRight: -size * spacing }, text),
  );
}

/** 写真がないときの題名とタグ。岩波文庫の題名と著者名のように、大きい帯のすぐ下に小さい帯を詰めて積む */
function pageTitle(post: Post, background: string): Node {
  const size = 50;
  const side = 10;
  return box(
    { flexDirection: 'column', alignItems: 'flex-start' },
    ...titleLines(post.data.title, size, PAGE.size - side * 2).map((line) =>
      box({ padding: `6px ${side}px`, background }, face(line, size, TITLE.letterSpacing, { fontWeight: 500 })),
    ),
    box(
      { flexDirection: 'column', alignItems: 'flex-start', gap: 5, marginTop: 10 },
      ...post.data.tags.map((tag) => box({ padding: '4px 8px', background }, face(`#${tag}`, 20, 0.02))),
    ),
  );
}

/** satori は oklch を読めないので、sRGB に直す */
function rgbOf(oklch: string): string {
  const [l = 0, c = 0, h = 0] = (oklch.match(/[\d.]+/g) ?? []).map(Number);
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const channels = [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ].map((linear) => {
    const x = Math.min(1, Math.max(0, linear));
    return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055));
  });
  return `rgb(${channels.join(', ')})`;
}

/** アイコンとサイト名。大きさは文字に合わせる。lift は字を上げる量（文字の大きさに対する比） */
const iconSizeOf = (fontSize: number) => Math.round(fontSize * 1.5);
const siteMark = (icon: string, fontSize: number, style: Style, lift = 0.14): Node => {
  const iconSize = iconSizeOf(fontSize);
  return box(
    { position: 'absolute', alignItems: 'center', gap: Math.round(fontSize * 0.4), fontSize, lineHeight: 1, letterSpacing: '0.03em', ...style },
    { type: 'img', props: { src: icon, width: iconSize, height: iconSize, style: { borderRadius: iconSize } } },
    // 字の上に空きがあり、中央に揃えるとアイコンより下がって見える
    box({ marginTop: -fontSize * lift }, 'Akitoshi Lab.'),
  );
};

/** 一覧と同じく、説明の最初の一文を「」で囲む。「 の左の空きは詰めて、行の頭を揃える */
function leadBlock(description: string, maxWidth: number): Node {
  const { size, maxLines, gap } = LEAD;
  const phrases = clamp(phrasesOf(`${description.split('。')[0]}」`), size, maxLines, maxWidth);
  return box(
    { flexDirection: 'column', gap: size * gap },
    ...balancedLines(phrases, size, maxWidth).map((line, i) =>
      face((i === 0 ? '「' : '') + line.trimEnd(), size, 0, { marginLeft: i === 0 ? -size / 2 : 0 }),
    ),
  );
}

/** 写真があれば全面に敷く。なければ、真ん中の正方形に岩波文庫のカバーのように組む */
function defaultLayout(post: Post, icon: string, photo: string | undefined): Node {
  const band = bandColorOf(post.id);
  if (photo) {
    return box(
      { position: 'relative', width: '100%', height: '100%', backgroundImage: `url(${photo})` },
      box({ position: 'absolute', left: MARGIN, bottom: MARGIN }, photoTitle(post.data.title, band)),
      // 左下を軸に右へ倒すと、軸の右下に立つ
      siteMark(icon, TAG.size, {
        left: OG_SIZE.width - MARGIN - TAG.height,
        bottom: OG_SIZE.height - MARGIN,
        height: TAG.height,
        // アイコンの左右の余白（7px）に、上も揃える
        padding: '0 9px 0 7px',
        whiteSpace: 'nowrap',
        transform: 'rotate(90deg)',
        transformOrigin: 'bottom left',
        background: '#181A1B',
        color: '#ffffff',
      }, 0.19), // 小文字が左に寄って見えるので、札の中では少し右へ出す
    );
  }
  const category = post.data.category && categories[post.data.category];
  return box(
    { position: 'relative', width: '100%', height: '100%', background: color.page },
    box({ position: 'absolute', left: PAGE.left, top: MARGIN }, pageTitle(post, band)),
    box(
      { position: 'absolute', left: PAGE.left + PAGE.size * (1 - GOLDEN), top: MARGIN + PAGE.size * GOLDEN },
      leadBlock(post.data.description, PAGE.size * GOLDEN),
    ),
    box(
      { position: 'absolute', left: PAGE.left, bottom: MARGIN },
      category ? face(category.label, 24, 0.1, { fontWeight: 700, color: rgbOf(category.color) }) : '',
    ),
    // 右下を軸に右へ倒すと、高さ（アイコンの大きさ）の分だけ軸の右に出る
    siteMark(icon, 18, {
      right: MARGIN + iconSizeOf(18),
      bottom: MARGIN,
      transform: 'rotate(90deg)',
      transformOrigin: 'bottom right',
      color: '#6b7280',
    }),
  );
}

/** 記事の写真の場所。cover を先頭に、本文の写真を出てくる順に並べる */
function photosOf(post: Post): string[] {
  if (!post.filePath) return [];
  const { frontmatter, localImagePaths = [] } = (post.rendered?.metadata ?? {}) as {
    frontmatter?: { cover?: string };
    localImagePaths?: string[];
  };
  const cover = frontmatter?.cover;
  // 記事のフォルダの外にあるのは、リンクのカードの画像
  const body = localImagePaths.filter((path) => path.startsWith('./') && path !== cover);
  const folder = dirname(post.filePath);
  return [...new Set(cover ? [cover, ...body] : body)].map((path) => resolve(folder, path));
}

const cropped = (path: string, width: number, height: number) =>
  sharp(path).rotate().resize(width, height, { fit: 'cover' });

async function loadPhoto(post: Post): Promise<Buffer | undefined> {
  if (!post.data.cover) return undefined;
  return cropped(photosOf(post)[0]!, OG_SIZE.width, OG_SIZE.height).jpeg({ quality: 90 }).toBuffer();
}

/** 写真を敷き詰めるときの [列, 行]。枚数が足りる中で、いちばん多いものを使う */
const GRIDS = [[4, 3], [3, 2], [2, 2], [2, 1], [1, 1]] as const;

/** どの記事からも同じくらいの枚数を、記事の始めから終わりまで散らして選ぶ */
function pickPhotos(posts: Post[], count: number): string[] {
  const share = Math.ceil(count / posts.length);
  const picked = posts.map((post) => {
    const photos = photosOf(post);
    const size = Math.min(share, photos.length);
    return Array.from({ length: size }, (_, i) => photos[Math.floor((i * photos.length) / size)]!);
  });
  // 同じ記事の写真が固まらないよう、1枚ずつ順に取る
  return Array.from({ length: share }, (_, i) => picked.flatMap((photos) => photos[i] ?? [])).flat().slice(0, count);
}

/** 記事の写真を敷き詰めた1枚。写真がなければ undefined */
async function collage(posts: Post[]): Promise<string | undefined> {
  for (const [columns, rows] of GRIDS) {
    const photos = pickPhotos(posts, columns * rows);
    if (photos.length < columns * rows) continue;
    const width = OG_SIZE.width / columns;
    const height = OG_SIZE.height / rows;
    const tiles = await Promise.all(
      photos.map(async (path, i) => ({
        input: await cropped(path, width, height).toBuffer(),
        left: (i % columns) * width,
        top: Math.floor(i / columns) * height,
      })),
    );
    const data = await sharp({ create: { ...OG_SIZE, channels: 3, background: color.page } })
      .composite(tiles)
      .jpeg({ quality: 90 })
      .toBuffer();
    return dataUri('jpeg', data);
  }
  return undefined;
}

const titleLayout = (title: string, icon: string, photo: string | undefined): Node =>
  photo ? photoLayout(title, icon, photo) : pageLayout(title, icon);

export async function renderOgImage(post: Post): Promise<Buffer> {
  const [icon, photo] = await Promise.all([loadAvatar(), loadPhoto(post)]);
  const uri = photo && dataUri('jpeg', photo);
  return renderImage(
    templateOf(post) === 'travel'
      ? titleLayout(post.data.title, icon, uri)
      : defaultLayout(post, icon, uri),
  );
}

export const renderTagOgImage = async (tag: string, posts: Post[]) =>
  renderImage(titleLayout(`#${tag}`, await loadAvatar(), await collage(posts)));

async function renderImage(layout: Node): Promise<Buffer> {
  const fonts = await loadFonts();
  const root = box({ width: '100%', height: '100%', fontFamily: 'latin, japanese' }, layout);
  const svg = await satori(root as Parameters<typeof satori>[0], { ...OG_SIZE, fonts });
  return sharp(Buffer.from(svg)).jpeg({ quality: 88, chromaSubsampling: '4:4:4' }).toBuffer();
}
