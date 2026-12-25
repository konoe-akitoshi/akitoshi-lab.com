import { geoArea, geoMercator, geoPath } from 'd3-geo';
import { feature } from 'topojson-client';
import type { MultiPolygon } from 'geojson';
import type { GeometryCollection, Topology } from 'topojson-specification';
import landTopology from 'world-atlas/land-10m.json';
import { goalOf, type Leg, type TimelineData } from './data';
import { modes } from './modes';

// 地図の計算。描く大きさを受け取り、SVG に入れる座標を返す。見た目は TimelineMap.astro で決める

const topology = landTopology as unknown as Topology;
const landPolygons = feature(topology, topology.objects.land as GeometryCollection<object>)
  .features.flatMap(({ geometry }) => (geometry as MultiPolygon).coordinates)
  .map((coordinates) => ({ type: 'Polygon' as const, coordinates }))
  // ごく小さい島には、丸めで向きが裏返り、地球全体を塗る形になったものがある
  .filter((polygon) => geoArea(polygon) < 2 * Math.PI);

const lineOf = ({ path }: Leg) => ({ type: 'LineString' as const, coordinates: path });

export function drawMap({ legs, photos }: TimelineData, width: number, height: number) {
  // 飛行機の行き先まで入れると現地が小さくなるので、地上の区間に合わせ、飛行機の線は端で切る
  const ground = legs.filter(({ mode }) => mode !== 'plane');
  const area = { type: 'MultiLineString' as const, coordinates: (ground.length ? ground : legs).map(({ path }) => path) };
  const projection = geoMercator().fitExtent([[48, 40], [width - 48, height - 40]], area);
  // 短い移動だけの日に寄りすぎると、どこなのか分からなくなる。海岸線が入るよう、地図の幅は150kmより狭くしない
  const center = projection.invert!([width / 2, height / 2])!;
  const maxScale = (6371 * Math.cos((center[1] * Math.PI) / 180) * width) / 150;
  if (projection.scale() > maxScale) {
    projection.scale(maxScale).translate([0, 0]);
    const [x, y] = projection(center)!;
    projection.translate([width / 2 - x, height / 2 - y]);
  }
  projection.clipExtent([[-10, -10], [width + 10, height + 10]]);
  const draw = geoPath(projection).digits(1);

  const goal = goalOf(legs);
  const [x, y] = projection(goal.path.at(-1)!)!;
  const [fromX] = projection(goal.path[0]!)!;

  // 位置は約1km 単位に丸めてあるので、同じ所で撮った写真は1つの点になる
  const spots = [...new Map(photos.map(({ at }) => [String(at), at])).values()]
    .map((at) => projection(at)!)
    .map(([x, y]) => ({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 }));

  return {
    land: landPolygons.map((polygon) => draw(polygon) ?? '').join(''),
    routes: legs.map((leg) => ({ line: modes[leg.mode].line, d: draw(lineOf(leg)) ?? '' })),
    spots,
    // 地名が道筋に重ならないよう、来た方向の反対側に出す
    goal: { x, y, name: goal.to, nameOnLeft: fromX > x },
  };
}
