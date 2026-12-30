// 書き出しの読み込みと補正。大きなファイルでも画面が止まらないよう、裏で動かす。ファイルはこのブラウザの外へ出ない
import { buildLog, distance, openGoogle, toGeoJSON, type Leg, type Mode, type Position, type Records } from '../../../scripts/trip-log';
import { tileAtlas } from '../../../scripts/trip-log/tiles';
import type { Airports, Routes } from '../../../scripts/trip-log/usual';

/** 記録のままの移動 */
export interface RawLeg {
  start: string;
  end: string;
  mode: Mode;
  km: number;
  path: Position[];
}
export interface Day {
  date: string;
  legs: RawLeg[];
  /** 自宅から一番離れた距離（km）。自宅の記録がなければ undefined */
  far?: number;
}
export type Ask = { type: 'open'; file: Blob } | { type: 'correct'; id: number; from: string; to: string };
export type Answer =
  | { type: 'opened'; days: Day[] }
  | { type: 'leg'; id: number; leg: Leg; done: number; all: number }
  | { type: 'done'; id: number; checks: string[][]; geojson: string }
  | { type: 'error'; id?: number; message: string };

const post = (answer: Answer) => self.postMessage(answer);

// 飛行機のいつもの道。scripts/flight-routes.ts で作る。飛行機に乗った日にだけ、その地域の分を読む
const files = import.meta.glob<string>('./flight-routes/*.json', { query: '?url', import: 'default', eager: true });
const loaded = new Map<string, Promise<unknown>>();
function load<T>(name: string): Promise<T> {
  const file = files[`./flight-routes/${name}.json`]!;
  const reading = loaded.get(name) ?? fetch(file).then((response) => {
    if (!response.ok) throw new Error('飛行機の道の一覧を読めませんでした。少し待ってやり直してください');
    return response.json();
  });
  loaded.set(name, reading);
  reading.catch(() => loaded.delete(name));
  return reading as Promise<T>;
}
const atlas = tileAtlas({ airports: () => load<Airports>('airports'), routes: async (region) => (`./flight-routes/${region}.json` in files ? load<Routes>(region) : {}) });
/** 新しく頼まれたら、前の補正はやめる */
let latest = 0;
class Stopped extends Error {}
let records: ((from: string, to: string) => Records) | undefined;

function daysOf({ trips, track, homes }: Records): Day[] {
  const days = new Map<string, Day>();
  const times = track.map(({ time, at }) => ({ time: Date.parse(time), at })).sort((a, b) => a.time - b.time);
  let next = 0;
  for (const { start, end, mode, km, from, to } of trips.toSorted((a, b) => Date.parse(a.start) - Date.parse(b.start))) {
    const [began, ended] = [Date.parse(start), Date.parse(end)];
    while (next < times.length && times[next]!.time <= began) next++;
    const path = [from];
    for (let i = next; i < times.length && times[i]!.time < ended; i++) path.push(times[i]!.at);
    path.push(to);
    const date = start.slice(0, 10);
    const day = days.get(date) ?? days.set(date, { date, legs: [] }).get(date)!;
    day.legs.push({ start, end, mode, km, path });
    // 引っ越した人もいるので、一番近い自宅から測る
    if (homes.length) for (const p of [from, to]) day.far = Math.max(day.far ?? 0, homes.reduce((least, home) => Math.min(least, distance(home, p)), Infinity));
  }
  return [...days.values()];
}

self.onmessage = async ({ data }: MessageEvent<Ask>) => {
  const id = data.type === 'correct' ? data.id : undefined;
  latest++;
  const turn = latest;
  try {
    if (data.type === 'open') {
      records = openGoogle(await data.file.text());
      const days = daysOf(records('0', '9'));
      if (!days.length) throw new Error('移動の記録が見つかりませんでした');
      post({ type: 'opened', days });
    } else {
      const { legs, checks } = await buildLog(records!(data.from, data.to), atlas, async (leg, done, all) => {
        post({ type: 'leg', id: data.id, leg, done, all });
        await new Promise((next) => setTimeout(next));
        if (turn !== latest) throw new Stopped();
      });
      post({ type: 'done', id: data.id, checks: legs.map((_, i) => checks.filter(({ leg }) => leg === i).map(({ what }) => what)), geojson: toGeoJSON(legs) });
    }
  } catch (error) {
    if (error instanceof Stopped) return;
    const message = error instanceof SyntaxError ? 'JSON として読めませんでした。ファイルを確かめてください' : error instanceof Error ? error.message : String(error);
    post({ type: 'error', id, message });
  }
};
