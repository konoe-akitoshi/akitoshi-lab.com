// 飛行機の、その日のその便の航跡を探す。scripts/timeline-route.ts から使う。
//
// 元は adsb.lol が毎日公開している、世界中の飛行機の位置（ODbL。使ったら出典を書く）。1日分は数GB あるので、
// 中の heatmap（30分ごとに1つ、全部の飛行機の位置を10〜30秒おきに並べたもの）だけを、必要な時間の分だけ読む。
// 形式: https://github.com/wiedehopf/readsb の heatmap
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { distance, type Position } from './timeline';

interface Fix {
  /** UTC のミリ秒 */
  time: number;
  at: Position;
  /** フィート。地上にいるときは undefined */
  altitude?: number;
}
interface Aircraft {
  calls: string[];
  fixes: Fix[];
}
export interface Flight {
  /** 便名（無線の呼び出し名）。例: JAL585 */
  flight: string;
  /** 空港から空港まで記録がそろっているときだけ入る。途切れた所を補うと、本当の記録と見分けられなくなる */
  path?: Position[];
  /** 記録が残っていた割合（0〜1） */
  coverage: number;
  /** 次に近かった便 */
  others: string[];
}

const MINUTE = 60_000;
const SLOT = 30 * MINUTE;
/** 記録の時刻は日本の時刻で書いてある */
const ZONE = '+09:00';
/** 記録の前後に、この時間だけ余分に読む */
const MARGIN = 20 * MINUTE;
/** 測位の誤差で、離陸の後に始まった、着陸の前に終わった、となるのを許す幅 */
const SLACK = 5 * MINUTE;
/** 空港のまわりとみなす距離（km） */
const NEAR = 60;
/** 区間のこれより少ない割合しか記録がなければ、似た所を飛ぶ別の便と見分けられないので使わない */
const COVERAGE = 0.8;
/** 記録がこの割合よりそろっていれば、途切れていないとみなす */
const COMPLETE = 0.95;
/** これより長く位置が途絶えた所は、記録がないものとして数える */
const SILENCE = 3 * MINUTE;
/** 出発の記録から離陸まで、着陸から到着の記録まで、これより長くは待たないとみなす */
const WAIT = 45 * MINUTE;
/** 記録の抜けをならしたときの速さ（km/分）。着陸の時刻の見当をつけるのに使う */
const SPEED = 11;
/** 降りる途中の飛行機は、空港から1km 手前ごとに、だいたいこの高さ（フィート）にいる */
const GLIDE = 160;
/** これより速く動いた点は、測位が飛んだものとして捨てる（km/分） */
const MAX_SPEED = 22;

const day = (time: number) => new Date(time).toISOString().slice(0, 10).replaceAll('-', '.');

/** 複数に分けて公開されている tar を、1つにつながったものとして読む */
class Archive {
  #parts: { url: string; start: number; size: number }[] = [];
  size = 0;

  static async open(date: string) {
    const tag = `v${date}-planes-readsb-prod-0`;
    const response = await fetch(`https://api.github.com/repos/adsblol/globe_history_${date.slice(0, 4)}/releases/tags/${tag}`);
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(`飛行機の記録（${date}）を開けませんでした（${response.status}）`);
    const { assets } = await response.json() as { assets: { name: string; size: number; browser_download_url: string }[] };
    const archive = new Archive();
    for (const { name, size, browser_download_url: url } of assets.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!/\.tar(\.\w+)?$/.test(name)) continue;
      archive.#parts.push({ url, start: archive.size, size });
      archive.size += size;
    }
    return archive.size ? archive : undefined;
  }

  async read(from: number, length: number): Promise<Buffer> {
    const to = Math.min(from + length, this.size);
    const chunks = await Promise.all(this.#parts.filter(({ start, size }) => start < to && start + size > from).map(async ({ url, start, size }) => {
      const range = `bytes=${Math.max(from - start, 0)}-${Math.min(to - start, size) - 1}`;
      for (let attempt = 0; ; attempt++) {
        const response = await fetch(url, { headers: { Range: range }, signal: AbortSignal.timeout(90_000) }).catch(() => undefined);
        // 範囲を無視して全部を返されたら、数GB になるので読まない
        if (response?.status === 206) return Buffer.from(await response.arrayBuffer());
        await response?.body?.cancel();
        if (attempt === 2) throw new Error('飛行機の記録を読めませんでした。少し待ってやり直してください');
        await new Promise((done) => setTimeout(done, 2_000));
      }
    }));
    return Buffer.concat(chunks);
  }

  /** 30分ごとのファイルの場所。tar には目次がないので、見出しをいくつか見て heatmap のある所を絞り込む */
  async slots() {
    const WINDOW = 3_000_000;
    const PROBE = 200_000_000;
    const headers = async (offset: number) => {
      const bytes = await this.read(offset, WINDOW);
      const found = [];
      for (let i = 0; i + 512 <= bytes.length; ) {
        const header = headerOf(bytes.subarray(i, i + 512));
        if (header) found.push({ ...header, offset: offset + i });
        i += 512 + (header ? Math.ceil(header.size / 512) * 512 : 0);
      }
      return found;
    };
    /** heatmap の1つは大きいので、見出しがなければその中にいる */
    const inside = (list: { name: string }[]) => list.length === 0 || list.some(({ name }) => name.startsWith('./heatmap/'));
    const probes = await Promise.all(Array.from({ length: Math.ceil(this.size / PROBE) }, async (_, i) => ({ offset: i * PROBE, list: await headers(i * PROBE) })));
    const hit = probes.findIndex(({ list }) => inside(list));
    if (hit < 0) return new Map<number, { offset: number; size: number }>();
    let { offset: high, list } = probes[hit]!;
    let low = probes[hit - 1]?.offset ?? 0;
    while (high - low > WINDOW / 2) {
      const middle = Math.floor((low + high) / 2 / 512) * 512;
      const found = await headers(middle);
      if (inside(found)) [high, list] = [middle, found];
      else low = middle;
    }
    let first = [...await headers(low), ...list].find(({ name }) => name.startsWith('./heatmap/'));
    const slots = new Map<number, { offset: number; size: number }>();
    while (first?.name.startsWith('./heatmap/')) {
      const slot = first.name.match(/(\d+)\.bin/)?.[1];
      if (slot) slots.set(Number(slot), { offset: first.offset + 512, size: first.size });
      const next: number = first.offset + 512 + Math.ceil(first.size / 512) * 512;
      const header = headerOf(await this.read(next, 512));
      first = header && { ...header, offset: next };
    }
    return slots;
  }
}

function headerOf(bytes: Buffer) {
  if (bytes.toString('latin1', 257, 262) !== 'ustar') return undefined;
  return { name: bytes.toString('utf8', 0, 100).replace(/\0.*$/s, ''), size: parseInt(bytes.toString('latin1', 124, 135), 8) || 0 };
}

/** 1つのファイルから、範囲の中の飛行機だけを取り出す */
function parse(raw: Buffer, inside: (at: Position) => boolean, planes: Map<number, Aircraft>) {
  const bytes = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
  let time: number | undefined;
  for (let i = 0; i + 16 <= bytes.length; i += 16) {
    const id = bytes.readUInt32LE(i);
    if (id === 0x0e7f7c9d) {
      time = bytes.readUInt32LE(i + 4) * 2 ** 32 + bytes.readUInt32LE(i + 8);
      continue;
    }
    if (time === undefined) continue;
    const address = id & 0xffffff;
    const lat = bytes.readInt32LE(i + 4);
    // 位置ではなく、便名を書いた行
    if (lat >= 2 ** 30) {
      const call = bytes.toString('latin1', i + 8, i + 16).replace(/[\0 ]+$/, '');
      const plane = planes.get(address);
      if (/^\w+$/.test(call) && plane && !plane.calls.includes(call)) plane.calls.push(call);
      else if (/^\w+$/.test(call) && !plane) planes.set(address, { calls: [call], fixes: [] });
      continue;
    }
    const at: Position = [bytes.readInt32LE(i + 8) / 1e6, lat / 1e6];
    if (!inside(at)) continue;
    if (!planes.has(address)) planes.set(address, { calls: [], fixes: [] });
    const height = bytes.readInt16LE(i + 12);
    planes.get(address)!.fixes.push({ time, at, altitude: height === -123 ? undefined : height * 25 });
  }
}

/** 出発と到着の時刻と場所のまわりを飛んでいた飛行機。同じ区間は手元に残したものを使う */
async function planesAround(from: Position, to: Position, start: number, end: number, cache: string): Promise<Aircraft[] | undefined> {
  const file = `${cache}/flight-${start}-${end}-${[...from, ...to].map((n) => n.toFixed(2)).join('_')}.json`;
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const margin = 2;
  const [west, east] = [Math.min(from[0], to[0]) - margin, Math.max(from[0], to[0]) + margin];
  const [south, north] = [Math.min(from[1], to[1]) - margin, Math.max(from[1], to[1]) + margin];
  const wanted = [];
  for (let time = Math.floor((start - MARGIN) / SLOT) * SLOT; time < end + MARGIN; time += SLOT) wanted.push(time);

  const planes = new Map<number, Aircraft>();
  for (const [date, times = []] of Object.entries(Object.groupBy(wanted, day))) {
    const archive = await Archive.open(date);
    if (!archive) return undefined;
    const slots = await archive.slots();
    const files = await Promise.all(times.map((time) => {
      const slot = slots.get((time % (24 * 60 * MINUTE)) / SLOT);
      return slot && archive.read(slot.offset, slot.size);
    }));
    for (const bytes of files) if (bytes) parse(bytes, ([lng, lat]) => lng > west && lng < east && lat > south && lat < north, planes);
  }
  const found = [...planes.values()].filter(({ fixes }) => fixes.length > 1);
  for (const { fixes } of found) fixes.sort((a, b) => a.time - b.time);
  mkdirSync(cache, { recursive: true });
  writeFileSync(file, JSON.stringify(found));
  return found;
}

/** 同じ機体が何便も飛ぶので、地上にいた所と、長く途切れた所で分ける */
function* hops({ calls, fixes }: Aircraft) {
  let hop: Fix[] = [];
  for (const [i, fix] of fixes.entries()) {
    const before = fixes[i - 1];
    if (fix.altitude === undefined || (before && fix.time - before.time > 60 * MINUTE)) {
      if (hop.length > 1) yield { calls, fixes: hop };
      hop = [];
    }
    if (fix.altitude === undefined) continue;
    const last = hop.at(-1);
    if (last && distance(last.at, fix.at) > MAX_SPEED * Math.max((fix.time - last.time) / MINUTE, 0.2)) continue;
    hop.push(fix);
  }
  if (hop.length > 1) yield { calls, fixes: hop };
}

/** 記録の時刻と場所に一番合う便。なければ undefined。flight を渡すと、その便だけを探す */
export async function findFlight({ from, to, start, end, flight, cache }: { from: Position; to: Position; start: string; end: string; flight?: string; cache: string }): Promise<Flight | undefined> {
  const [began, ended] = [start, end].map((time) => Date.parse(`${time}:00${ZONE}`)) as [number, number];
  const planes = await planesAround(from, to, began, ended, cache);
  const whole = distance(from, to);
  const candidates = [];
  for (const { calls, fixes } of (planes ?? []).flatMap((plane) => [...hops(plane)])) {
    if (!calls.length || (flight && !calls.includes(flight))) continue;
    const [first, last] = [fixes[0]!, fixes.at(-1)!];
    const [before, after] = [distance(from, first.at), distance(last.at, to)];
    // 記録の途切れた先は、まっすぐ飛んだものとして見当をつける
    const takeoff = first.time - (before / SPEED) * MINUTE;
    const landing = last.time + (after / SPEED) * MINUTE;
    const coverage = Math.max(0, 1 - (before + after) / whole);
    const waits = [takeoff - began, ended - landing];
    if (waits.some((wait) => wait < -SLACK)) continue;
    const cost = waits[0]! + waits[1]!;
    if (flight) {
      // 便名が分かっていれば、途中しか記録がなくてもその便とみなす
      if (before + after < whole) candidates.push({ calls, fixes, coverage, cost });
      continue;
    }
    // 途切れたときの高さが、そこから空港へ降りるには低すぎるなら、別の空港の便
    const wrong = (rest: number, { altitude = 0 }: Fix) => rest > NEAR && altitude < rest * GLIDE * 0.5 && altitude < 20_000;
    if (coverage < COVERAGE || Math.min(before, after) > NEAR || wrong(before, first) || wrong(after, last)) continue;
    if (waits.some((wait) => wait > WAIT)) continue;
    candidates.push({ calls, fixes, coverage, cost });
  }
  candidates.sort((a, b) => (flight ? b.coverage - a.coverage : a.cost - b.cost));
  const [best, ...rest] = candidates;
  if (!best) return undefined;
  const missing = best.fixes.reduce((sum, { at, time }, i) => {
    const before = best.fixes[i - 1];
    return before && time - before.time > SILENCE ? sum + distance(before.at, at) : sum;
  }, 0);
  const coverage = Math.max(0, best.coverage - missing / whole);
  return {
    flight: flight ?? best.calls.join('/'),
    path: coverage < COMPLETE ? undefined : [from, ...best.fixes.map(({ at }) => at), to],
    coverage,
    others: rest.map(({ calls, cost }) => `${calls.join('/')}（+${Math.round((cost - best.cost) / MINUTE)}分）`),
  };
}
