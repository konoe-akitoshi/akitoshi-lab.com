// OpenStreetMap から、道や海岸線を取ってくる。線を引く所と、地名を調べる所で使う
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

export interface Way {
  nodes: number[];
  geometry?: { lat: number; lon: number }[];
  tags: Record<string, string>;
}
/** 名前のある場所。広いものは bounds、点は lat と lon に位置がある */
export interface Spot {
  lat?: number;
  lon?: number;
  bounds?: { minlat: number; minlon: number; maxlat: number; maxlon: number };
  tags: Record<string, string>;
}

const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];

/** 無料で借りているサーバーなので、一度に1つだけ頼む */
let queue: Promise<unknown> = Promise.resolve();
const wait = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));

/** 同じ問い合わせは、手元に残したものを使う */
export async function overpass<T = Way>(query: string, cache: string): Promise<T[]> {
  const file = `${cache}/${createHash('sha1').update(query).digest('hex')}.json`;
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')).elements;
  const asked = queue.then(() => ask(query));
  queue = asked.catch(() => undefined);
  const text = await asked;
  mkdirSync(cache, { recursive: true });
  writeFileSync(file, text);
  return JSON.parse(text).elements;
}

async function ask(query: string): Promise<string> {
  // 混んでいると断られるので、だんだん長く間をあけて頼む
  for (const pause of [0, 5, 15, 30]) {
    await wait(pause);
    for (const server of SERVERS) {
      const text = await fetch(server, {
        method: 'POST',
        headers: { 'User-Agent': 'trip-log/1.0', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(75_000),
      }).then((response) => (response.ok ? response.text() : undefined)).catch(() => undefined);
      // 途中で打ち切られた答えは、成功の形で「remark」を付けて返ってくる
      if (text && !/"remark":\s*"runtime error/.test(text)) return text;
    }
  }
  throw new Error('OpenStreetMap のデータを取得できませんでした。少し待ってやり直してください（取れた分は残っているので、続きから始まります）');
}
