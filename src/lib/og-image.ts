import { createHash } from 'node:crypto';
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

/**
 * 旅行記のほかの記事。岩波文庫のカバーが落ち着いて見える理由を借りて組む。
 * - 強いのは題名の色の帯だけにする。文章とサイト名は、細く小さくする
 * - 横長の紙をいっぱいに使わず、題名と文章は左右の余白（side）を広く取って寄せる
 * - 題名の下端と文章の上端は、紙の高さを黄金比で分ける2本の線に合わせる。題名は行が増えたら
 *   上に伸ばし、紙の余白（margin）まで届いたら下に伸ばす
 * - 文章は題名と左を揃えず、余白の内側の幅を黄金比で分ける線まで右へずらす
 * - サイト名は、寄せた幅に合わせず、紙全体の右下の隅に、アイコンごと90度倒して小さく灰色で置く
 * - 文字の大きさは、題名の長さや写真の有無で変えない
 * 写真があれば、題名を左下に、サイト名を対角の右上に置く。サイト名は小さな黒い札に載せ、同じ向きに倒す。
 * どちらも紙の余白（margin）の内側に置く。X は画像の角を丸く切るので、端から離しておく
 */
/** margin は紙の端からの余白、side は写真がないときの題名と文章の左右の余白（左に寄せた黄金らせんが、題名の頭から入って文章へ巻き込む位置） */
const COVER = { margin: 58, side: 180 };
/** 写真があるときのサイト名の札。height は倒したあとの幅になる */
const TAG = { size: 20, height: 44 };
/** 題名は省略しない。maxLines は、文章に重ならずに入る行数 */
const TITLE = { size: 56, side: 16, maxLines: 4, letterSpacing: 0.03 };
/** 写真がないときの文章。題名の帯より目立たないよう、細い字を小さく、行間を広く組む */
const LEAD = { size: 28, maxWidth: 530, maxLines: 3, lineHeight: 1.9 };
const GOLDEN = 0.618;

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

/** 文字の幅の目安（全角を1とする） */
const widthOf = (text: string) => [...text].reduce((sum, char) => sum + (char.charCodeAt(0) < 256 ? 0.6 : 1), 0);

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

/** 色の帯に載せた題名。行の頭を揃え、行の帯どうしはつなげる。left から始めて、紙の右の余白まで使える */
function titleBand(title: string, background: string, left: number): Node {
  const { size, side, maxLines, letterSpacing } = TITLE;
  // 字間と、帯の左右の余白を引いた幅
  const maxWidth = (OG_SIZE.width - left - COVER.margin - side * 2) / (1 + letterSpacing);
  return box(
    { flexDirection: 'column', alignItems: 'flex-start', fontSize: size, fontWeight: 500, letterSpacing: `${letterSpacing}em`, lineHeight: 1.2, color: color.title },
    ...balancedLines(clamp(phrasesOf(title), size, maxLines, maxWidth), size, maxWidth).map((line) =>
      box({ padding: `0 ${side}px 8px`, background, whiteSpace: 'pre' }, line.trimEnd()),
    ),
  );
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
function leadBlock(description: string): Node {
  const { size, maxWidth, maxLines, lineHeight } = LEAD;
  const phrases = clamp(phrasesOf(`${description.split('。')[0]}」`), size, maxLines, maxWidth);
  return box(
    { flexDirection: 'column', fontSize: size, lineHeight, color: color.title },
    ...balancedLines(phrases, size, maxWidth).map((line, i) =>
      box({ whiteSpace: 'pre', marginLeft: i === 0 ? -size / 2 : 0 }, (i === 0 ? '「' : '') + line.trimEnd()),
    ),
  );
}

/** 写真があれば全面に敷く。なければ題名と文章を離して置く */
function defaultLayout(post: Post, icon: string, photo: string | undefined): Node {
  const { margin, side } = COVER;
  const title = titleBand(post.data.title, bandColorOf(post.id), photo ? margin : side);
  if (photo) {
    return box(
      { position: 'relative', width: '100%', height: '100%', backgroundImage: `url(${photo})` },
      box({ position: 'absolute', left: margin, bottom: margin }, title),
      // 左下を軸に右へ倒すと、軸の右下に立つ
      siteMark(icon, TAG.size, {
        left: OG_SIZE.width - margin - TAG.height,
        bottom: OG_SIZE.height - margin,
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
  return box(
    { position: 'relative', width: '100%', height: '100%', background: color.page },
    box(
      { position: 'absolute', left: side, top: margin, minHeight: OG_SIZE.height * (1 - GOLDEN) - margin, alignItems: 'flex-end' },
      title,
    ),
    // 行間の半分だけ上げて、文字の上端を線に合わせる
    box(
      {
        position: 'absolute',
        left: side + (OG_SIZE.width - side * 2) * (1 - GOLDEN),
        top: OG_SIZE.height * GOLDEN - (LEAD.size * (LEAD.lineHeight - 1)) / 2,
      },
      leadBlock(post.data.description),
    ),
    // 右下を軸に右へ倒すと、高さ（アイコンの大きさ）の分だけ軸の右に出る
    siteMark(icon, 18, {
      right: margin + iconSizeOf(18),
      bottom: margin,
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
