// 飛行機のいつもの道の一覧を作る。旅のログの補正を試すページ（/lab/trip-log/）で、本当に飛んだ線を引くために使う。
//
//   bun scripts/flight-routes.ts 2026-12-28
//
// その日の世界中の飛行機の記録（adsb.lol、ODbL。約800MB）を読み、空港の組ごとに1便を選ぶ。空港の位置は OurAirports（パブリックドメイン）
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { distance, thin, type Position } from './trip-log/geo';
import { Archive, ENOUGH, hops, isWhole, parse, type Aircraft } from './trip-log/flight';
import { mostUsual, regionOf, type Airports, type Routes } from './trip-log/usual';

const OUT = 'src/components/trip-log/flight-routes';
const AIRPORTS = 'https://davidmegginson.github.io/ourairports-data/airports.csv';
/** 線の細かさ（km）。空の上では、これより細かい違いは見えない */
const FINE = 0.5;
/** 端の記録から空港までの、許す距離（km） */
const REACH = 25;
/** 短すぎるものは、遊覧や訓練 */
const SHORTEST = 80;

const date = process.argv[2];
if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) throw new Error('日付を渡してください（例: bun scripts/flight-routes.ts 2026-12-28）');
const opened = await Archive.open(date!.replaceAll('-', '.'), 'node_modules/.cache/timeline');
if (!opened) throw new Error(`${date} の記録は公開されていません`);

/** 引用符の中のコンマを区切りとみなさずに、1行を分ける */
const cellsOf = (line: string) => [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(([, quoted, plain]) => quoted ?? plain ?? '');
const [header, ...lines] = (await (await fetch(AIRPORTS)).text()).trim().split('\n').map(cellsOf);
const column = (name: string) => header!.indexOf(name);
const [ident, type, lat, lng, scheduled] = ['ident', 'type', 'latitude_deg', 'longitude_deg', 'scheduled_service'].map(column) as [number, number, number, number, number];
const airports = lines.filter((cells) => cells[scheduled] === 'yes' && /_airport$/.test(cells[type]!)).map((cells) => ({ id: cells[ident]!, at: [cells[lng], cells[lat]].map((n) => Number(Number(n).toFixed(4))) as Position }));
/** 緯度1度ごとに分けて探す */
const rows = Object.groupBy(airports, ({ at }) => Math.floor(at[1]));
const airportAt = (p: Position) => [-1, 0, 1].flatMap((by) => rows[Math.floor(p[1]) + by] ?? []).map((airport) => ({ ...airport, far: distance(p, airport.at) })).filter(({ far }) => far < REACH).sort((a, b) => a.far - b.far)[0];

type Flown = { flight: string; heights: [number, number]; path: Position[] };
const found = new Map<string, Flown[]>();
const used = new Map<string, Position>();
function keep(plane: Aircraft) {
  for (const { calls, fixes } of hops(plane)) {
    const [first, last] = [fixes[0]!, fixes.at(-1)!];
    const [from, to] = [airportAt(first.at), airportAt(last.at)];
    if (!calls.length || !from || !to || distance(from.at, to.at) < SHORTEST || !isWhole(from.at, fixes, to.at)) continue;
    const pair = `${from.id}-${to.id}`;
    const flights = found.get(pair) ?? found.set(pair, []).get(pair)!;
    if (flights.length === ENOUGH) continue;
    flights.push({ flight: calls[0]!, heights: [first.altitude!, last.altitude!], path: thin(fixes.map(({ at }) => at), FINE).map((p) => p.map((n) => Number(n.toFixed(3))) as Position) });
    for (const { id, at } of [from, to]) used.set(id, at);
  }
}

// 1日分を一度に持つと大きすぎるので、30分ずつ読み、降りた飛行機から片付ける
const planes = new Map<number, Aircraft>();
/** これだけ位置が届かなければ、降りたとみなす（ミリ秒） */
const GONE = 60 * 60_000;
/** 位置を残す間隔（ミリ秒） */
const EVERY = 20_000;
for (const [, { offset, size }] of [...opened.slots].sort(([a], [b]) => a - b)) {
  parse(await opened.archive.read(offset, size), () => true, planes, EVERY);
  const now = [...planes.values()].reduce((latest, { fixes }) => Math.max(latest, fixes.at(-1)?.time ?? 0), 0);
  for (const [address, plane] of planes) {
    const last = plane.fixes.at(-1);
    if (last && last.altitude !== undefined && now - last.time < GONE) continue;
    if (last) keep(plane);
    planes.delete(address);
  }
}
planes.forEach(keep);

const routes: Routes = {};
for (const [pair, flights] of [...found].sort(([a], [b]) => a.localeCompare(b))) routes[pair] = { ...mostUsual(flights, ({ path }) => path)!, compared: flights.length };
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const save = (name: string, content: Airports | Routes) => writeFileSync(`${OUT}/${name}.json`, JSON.stringify(content));
save('airports', { date: date!, airports: Object.fromEntries([...used].sort(([a], [b]) => a.localeCompare(b))) });
for (const [region, list = []] of Object.entries(Object.groupBy(Object.entries(routes), ([pair]) => regionOf(pair)))) save(region, Object.fromEntries(list));
console.log(`${Object.keys(routes).length}組 ${used.size}空港 → ${OUT}`);
