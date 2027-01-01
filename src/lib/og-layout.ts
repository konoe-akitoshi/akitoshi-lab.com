/** 共有画像の寸法。組むとき（og-image.ts）と、補助線を引いて確かめるとき（scripts/og-guides.ts）の両方で使う */
export const OG_SIZE = { width: 1200, height: 630 };
/** 紙の端からの余白 */
export const MARGIN = 58;
export const GOLDEN = 0.618;
/** 写真がないときに中身を収める、真ん中の正方形の余白の内側 */
export const PAGE = { size: OG_SIZE.height - MARGIN * 2, left: (OG_SIZE.width - OG_SIZE.height) / 2 + MARGIN };
