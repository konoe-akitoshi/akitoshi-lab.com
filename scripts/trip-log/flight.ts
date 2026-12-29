// 飛行機の、その日のその便の航跡を探す。なければ、最近同じ区間を飛んだ便から、いつもの道を選ぶ。route.ts から使う。
//
// 元は adsb.lol が毎日公開している、世界中の飛行機の位置（ODbL。使ったら出典を書く）。1日分は数GB あるので、
// 中の heatmap（30分ごとに1つ、全部の飛行機の位置を10〜30秒おきに並べたもの）だけを、必要な時間の分だけ読む。
// 形式: https://github.com/wiedehopf/readsb の heatmap
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { distance, eastward, type Position } from './geo';
import { GLIDE, runwaysOf, toRunway, type Fix } from './runway';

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
/** 同じ区間を飛んだ、別の日の便 */
export interface Usual {
  flight: string;
  date: string;
  path: Position[];
  /** 比べた便の数 */
  compared: number;
}

const MINUTE = 60_000;
const SLOT = 30 * MINUTE;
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
/** これより速く動いた点は、測位が飛んだものとして捨てる（km/分） */
const MAX_SPEED = 22;

/** 「いつもの道」を選ぶのに集める便の数。これより増やしても、ほとんど良くならない */
const ENOUGH = 5;
/** 便が集まらないとき、何日前までさかのぼるか。長い便は1日分を読むだけで重いので、読む時間の合計でも止める（時間） */
const DAYS = 14;
const HOURS = 36;
/** 空港からこの距離（km）まで記録があれば、そこに離着陸したとみなす */
const AIRPORT = 8;
/** 途中がこれより長く抜けている便は、道の形が分からないので使わない（km） */
const HOLE = 80;

const day = (time: number) => new Date(time).toISOString().slice(0, 10).replaceAll('-', '.');

interface Part {
  url: string;
  start: number;
  size: number;
}
interface Slot {
  offset: number;
  size: number;
}

/** 複数に分けて公開されている tar を、1つにつながったものとして読む */
class Archive {
  #parts: Part[] = [];
  size = 0;

  /** 分かれ方と heatmap の場所は、一度調べたら手元に残す */
  static async open(date: string, cache: string) {
    const file = `${cache}/adsb-${date}.json`;
    if (existsSync(file)) {
      const { parts, size, slots } = JSON.parse(readFileSync(file, 'utf8'));
      return { archive: Object.assign(new Archive(), { size }).#with(parts), slots: new Map<number, Slot>(slots) };
    }
    const archive = await Archive.#find(date);
    if (!archive) return undefined;
    const slots = await archive.slots();
    mkdirSync(cache, { recursive: true });
    writeFileSync(file, JSON.stringify({ parts: archive.#parts, size: archive.size, slots: [...slots] }));
    return { archive, slots };
  }

  #with(parts: Part[]) {
    this.#parts = parts;
    return this;
  }

  static async #find(date: string) {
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
    if (hit < 0) return new Map<number, Slot>();
    let { offset: high, list } = probes[hit]!;
    let low = probes[hit - 1]?.offset ?? 0;
    while (high - low > WINDOW / 2) {
      const middle = Math.floor((low + high) / 2 / 512) * 512;
      const found = await headers(middle);
      if (inside(found)) [high, list] = [middle, found];
      else low = middle;
    }
    let first = [...await headers(low), ...list].find(({ name }) => name.startsWith('./heatmap/'));
    const slots = new Map<number, Slot>();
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
  // 日付変更線をまたぐ便もあるので、経度は出発地から東西にどれだけ離れているかで見る
  const across = eastward(from[0], to[0]);
  const [west, east] = [Math.min(0, across) - margin, Math.max(0, across) + margin];
  const [south, north] = [Math.min(from[1], to[1]) - margin, Math.max(from[1], to[1]) + margin];
  const wanted = [];
  for (let time = Math.floor((start - MARGIN) / SLOT) * SLOT; time < end + MARGIN; time += SLOT) wanted.push(time);

  const planes = new Map<number, Aircraft>();
  for (const [date, times = []] of Object.entries(Object.groupBy(wanted, day))) {
    const opened = await Archive.open(date, cache);
    if (!opened) return undefined;
    const { archive, slots } = opened;
    const files = await Promise.all(times.map((time) => {
      const slot = slots.get((time % (24 * 60 * MINUTE)) / SLOT);
      return slot && archive.read(slot.offset, slot.size);
    }));
    for (const bytes of files) if (bytes) parse(bytes, ([lng, lat]) => eastward(from[0], lng) > west && eastward(from[0], lng) < east && lat > south && lat < north, planes);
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
  const [began, ended] = [Date.parse(start), Date.parse(end)];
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
    path: coverage < COMPLETE ? undefined : await fromRunwayToRunway(from, best.fixes, to, cache),
    coverage,
    others: rest.map(({ calls, cost }) => `${calls.join('/')}（+${Math.round((cost - best.cost) / MINUTE)}分）`),
  };
}

/** 低い所で途切れた前後を、滑走路までつないだ線。滑走路が地図になければ、空港までまっすぐ結ぶ */
async function fromRunwayToRunway(from: Position, fixes: Fix[], to: Position, cache: string): Promise<Position[]> {
  const [departed, landed] = [await runwaysOf(from, cache), await runwaysOf(to, cache)];
  return [from, ...toRunway(fixes.toReversed(), departed, false).reverse(), ...fixes.map(({ at }) => at), ...toRunway(fixes, landed, true), to];
}

/** 線を同じ数の点に分ける。便どうしを、進んだ割合の同じ所で比べるため */
function even(path: Position[], count = 100): Position[] {
  const along = [0];
  for (let i = 1; i < path.length; i++) along.push(along[i - 1]! + distance(path[i - 1]!, path[i]!));
  let i = 1;
  return Array.from({ length: count + 1 }, (_, n) => {
    const target = (along.at(-1)! * n) / count;
    while (i < path.length - 1 && along[i]! < target) i++;
    const [a, b] = [path[i - 1]!, path[i]!];
    const t = (target - along[i - 1]!) / (along[i]! - along[i - 1]! || 1);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  });
}

/**
 * その日の航跡がそろっていないときに使う、いつもの道。最近の同じ時間帯に同じ区間を飛んだ便を集め、ほかの便に一番近い1便を選ぶ。
 * 平均や中央値と違って実際に飛んだ線なので、道が分かれている区間でも、誰も飛んでいない所を通らない
 */
export async function findUsual({ from, to, start, end, cache }: { from: Position; to: Position; start: string; end: string; cache: string }): Promise<Usual | undefined> {
  const DAY = 24 * 60 * MINUTE;
  const [began, ended] = [Date.parse(start), Date.parse(end)];
  /** 今日より前で一番近い、同じ時刻までに進める日数 */
  const latest = Math.floor((Date.now() - ended) / DAY);
  // 途切れた先は、空港へ降りる（空港から上がる）途中の高さなら、まっすぐつないでよい
  const reaches = (airport: Position, { at, altitude = 0 }: Fix) => {
    const rest = distance(airport, at);
    return rest < AIRPORT || (rest < NEAR && altitude > rest * GLIDE * 0.5);
  };
  const flights: { flight: string; date: string; fixes: Fix[]; even: Position[] }[] = [];
  const days = Math.min(DAYS, Math.ceil((HOURS * 60 * MINUTE) / (ended - began)));
  for (let back = 0; back < days && flights.length < ENOUGH; back++) {
    const shift = (latest - back) * DAY;
    const planes = await planesAround(from, to, began + shift, ended + shift, cache);
    for (const { calls, fixes } of (planes ?? []).flatMap((plane) => [...hops(plane)])) {
      if (!calls.length || !reaches(from, fixes[0]!) || !reaches(to, fixes.at(-1)!)) continue;
      if (fixes.some(({ at }, i) => i > 0 && distance(fixes[i - 1]!.at, at) > HOLE)) continue;
      flights.push({ flight: calls.join('/'), date: new Date(Date.parse(`${start.slice(0, 10)}T00:00Z`) + shift).toISOString().slice(0, 10), fixes, even: even([from, ...fixes.map(({ at }) => at), to]) });
    }
  }
  const apart = (a: Position[], b: Position[]) => a.reduce((sum, p, i) => sum + distance(p, b[i]!), 0);
  const [best] = flights
    .map(({ even: line, ...flight }) => ({ ...flight, cost: flights.reduce((sum, other) => sum + apart(line, other.even), 0) }))
    .sort((a, b) => a.cost - b.cost);
  return best && { flight: best.flight, date: best.date, path: await fromRunwayToRunway(from, best.fixes, to, cache), compared: flights.length };
}
