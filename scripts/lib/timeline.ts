// scripts/timeline*.ts で共通に使うもの

/** GeoJSON の決まりで 経度, 緯度 の順 */
export type Position = [lng: number, lat: number];

const flat = (lat: number) => Math.cos((lat * Math.PI) / 180);
/** 2点の距離（km） */
export const distance = (a: Position, b: Position) => Math.hypot((b[0] - a[0]) * flat((a[1] + b[1]) / 2), b[1] - a[1]) * 111.2;
/** 点と線分の距離（km） */
export const toSegment = (p: Position, a: Position, b: Position) => {
  const [ax, ay, bx, by] = [(a[0] - p[0]) * flat(p[1]), a[1] - p[1], (b[0] - p[0]) * flat(p[1]), b[1] - p[1]];
  const [dx, dy] = [bx - ax, by - ay];
  const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(ax + t * dx, ay + t * dy) * 111.2;
};

/**
 * timeline.geojson の書き方。1つの区間を、項目、via、線（geometry）の3行に分ける。
 * 人やAIが読んで直すのは項目と via だけなので、長い座標の行と混ざらないようにする
 */
export const format = (features: any[]) => {
  const lines = features.map(({ type, properties: { via, ...properties }, geometry }) => {
    const items = JSON.stringify(properties).slice(0, -1);
    return `{"type":"${type}","properties":${items}${via ? `,\n  "via":${JSON.stringify(via)}` : ''}},\n  "geometry":${JSON.stringify(geometry)}}`;
  });
  return `{"type":"FeatureCollection","features":[\n${lines.join(',\n')}\n]}\n`;
};
