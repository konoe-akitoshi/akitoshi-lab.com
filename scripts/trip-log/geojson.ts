// 作ったログの書き出し。GeoJSON（RFC 7946）なので、ほかの地図の道具でも開ける
import type { Leg } from './trip';

/**
 * timeline.geojson の書き方。1つの区間を、項目、via、（船なら track）、線（geometry）の行に分ける。
 * 人やAIが読んで直すのは項目と via だけなので、長い座標の行と混ざらないようにする
 */
export const format = (features: any[]) => {
  const lines = features.map(({ type, properties: { via, track, ...properties }, geometry }) => {
    const items = JSON.stringify(properties).slice(0, -1);
    return `{"type":"${type}","properties":${items}${via ? `,\n  "via":${JSON.stringify(via)}` : ''}${track ? `,\n  "track":${JSON.stringify(track)}` : ''}},\n  "geometry":${JSON.stringify(geometry)}}`;
  });
  return `{"type":"FeatureCollection","features":[\n${lines.join(',\n')}\n]}\n`;
};

/** 移動を GeoJSON の文字列にする。このあと人が確かめて直すためのもので、推測の線も区別しない。線は geometry に、ほかの項目は properties に入る。時刻は現地の時刻と時差に分ける */
export const toGeoJSON = (legs: Leg[]) =>
  format(legs.map(({ path, parts: _, via, track, start, end, from, to, ...properties }) => ({
    type: 'Feature',
    properties: { from, to, start: start.slice(0, 16), end: end.slice(0, 16), zones: [zone(start), zone(end)], ...properties, via, ...(track && { track: track.map(({ time, at }) => [time.slice(0, 16), ...at]) }) },
    geometry: { type: 'LineString', coordinates: path },
  })));
/** 人が確かめないまま渡すもの。線を裏付けで分け、basis（record、guess、unknown）を付ける */
export const partsToGeoJSON = (legs: Leg[]) =>
  format(legs.flatMap(({ parts, path: _, via: __, track: ___, ...properties }) => parts.map(({ basis, path }) => ({ type: 'Feature', properties: { ...properties, basis }, geometry: { type: 'LineString', coordinates: path } }))));
const zone = (time: string) => time.match(/(Z|[+-]\d{2}:\d{2})$/)?.[0] ?? 'Z';
