import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

// 紙に刷ったような地図。記事の旅のログと、補正を試すページ（src/components/trip-log/）で使う

maplibregl.setWorkerUrl(workerUrl);
export { maplibregl };

/** 描く細かさ。画面いっぱいに開くので、3倍の画面でも2倍までにして軽くする */
export const pixelRatio = () => Math.min(devicePixelRatio, 2);

const TILES = 'https://tiles.openfreemap.org/planet';

/** 地図の色。paper.css に書いてあるものを使う */
export const paletteOf = (box: HTMLElement) => {
  const css = getComputedStyle(box);
  const color = (name: string) => css.getPropertyValue(`--${name}`).trim();
  return { land: color('land'), wood: color('wood'), sea: color('sea'), coast: color('coast'), road: color('road'), rail: color('rail') };
};
export type Palette = ReturnType<typeof paletteOf>;

/** 道筋と写真が主役なので、地図の地名は出さない */
export const styleOf = (paper: Palette): maplibregl.StyleSpecification => ({
  version: 8,
  sources: { map: { type: 'vector', url: TILES } },
  layers: [
    { id: 'land', type: 'background', paint: { 'background-color': paper.land } },
    { id: 'wood', type: 'fill', source: 'map', 'source-layer': 'landcover', filter: ['==', ['get', 'class'], 'wood'], paint: { 'fill-color': paper.wood } },
    { id: 'river', type: 'line', source: 'map', 'source-layer': 'waterway', paint: { 'line-color': paper.sea } },
    { id: 'water', type: 'fill', source: 'map', 'source-layer': 'water', paint: { 'fill-color': paper.sea } },
    { id: 'coast', type: 'line', source: 'map', 'source-layer': 'water', filter: ['==', ['get', 'class'], 'ocean'], paint: { 'line-color': paper.coast, 'line-width': 0.8 } },
    { id: 'road', type: 'line', source: 'map', 'source-layer': 'transportation', filter: ['in', ['get', 'class'], ['literal', ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service']]], paint: { 'line-color': paper.road, 'line-width': ['interpolate', ['linear'], ['zoom'], 6, 0.6, 12, 3, 17, 9] } },
    { id: 'rail', type: 'line', source: 'map', 'source-layer': 'transportation', filter: ['==', ['get', 'class'], 'rail'], paint: { 'line-color': paper.rail } },
  ],
});
