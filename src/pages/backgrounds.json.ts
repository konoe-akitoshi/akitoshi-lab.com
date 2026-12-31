import { getBackgrounds } from '../data/gallery';

// トップの背景の候補。HTML には最初の1枚だけを入れ、残りは表示後にここから読んで選ぶ
export async function GET() {
  const photos = await getBackgrounds();
  return Response.json(photos.map(({ src, srcset }) => ({ src, srcset })));
}
