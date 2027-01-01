import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { create, type Font } from 'fontkitten';
import type { Font as SatoriFont } from 'satori';

/**
 * 共有画像の中だけで使うフォント。ページには読み込まない。
 * 字の幅や位置はここから計算するので、フォントを替えるときは FAMILY と依存パッケージを替えるだけでよい
 */
const FAMILY = 'zen-kaku-gothic-new';
const SUBSETS = ['latin', 'japanese'] as const;
const WEIGHTS = [400, 500, 700] as const;
type Weight = (typeof WEIGHTS)[number];
/** 文字の組み方。spacing は文字の大きさに対する字間 */
export type Type = { size: number; weight: Weight; spacing?: number };

const require = createRequire(import.meta.url);
export const fonts: SatoriFont[] = WEIGHTS.flatMap((weight) =>
  SUBSETS.map((name) => ({
    name,
    weight,
    style: 'normal' as const,
    data: readFileSync(require.resolve(`@fontsource/${FAMILY}/files/${FAMILY}-${name}-${weight}-normal.woff`)),
  })),
);
export const fontFamily = SUBSETS.join(', ');

const faces = new Map<Weight, Font[]>();
const facesOf = (weight: Weight) => {
  const found =
    faces.get(weight) ?? fonts.filter((font) => font.weight === weight).map(({ data }) => create(data as Buffer) as Font);
  faces.set(weight, found);
  return found;
};
const glyphOf = (char: string, weight: Weight) => {
  const code = char.codePointAt(0)!;
  const font = facesOf(weight).find((face) => face.hasGlyphForCodePoint(code));
  return font && { font, glyph: font.glyphForCodePoint(code) };
};

/** 1行に組んだときの幅（px） */
export const widthOf = (text: string, { size, weight, spacing = 0 }: Type) =>
  [...text].reduce((sum, char) => {
    const found = glyphOf(char, weight);
    return sum + size * ((found ? found.glyph.advanceWidth / found.font.unitsPerEm : 1) + spacing);
  }, 0);

/** 漢字の中心が、行の中心よりどれだけ下にあるか（文字の大きさに対する比）。四角い「国」で測る */
export const kanjiShift = (weight: Weight) => {
  const { font, glyph } = glyphOf('国', weight)!;
  return (font.ascent + font.descent - glyph.bbox.minY - glyph.bbox.maxY) / 2 / font.unitsPerEm;
};
