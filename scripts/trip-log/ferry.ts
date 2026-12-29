// 船の定期航路を、スマホの記録（track）でその日に通った所へずらす。route.ts から使う。
//
// 沖ではスマホの記録に、遠い陸の電波塔の位置が混ざる。数十km 外れ、記録からは見分けがつかないので、
// 「航路よりずっと岸に近くない」「船らしい速さで、航路を前へ進んでいる」点だけを使う。
import { overpass } from './overpass';
import { distance, minutes, type Fix, type Position } from './geo';

/** 航路が岸から離れている所で、岸までの距離がこの割合より近い点は、陸の電波塔とみなす */
const ASHORE = 0.3;
/** 岸までの距離を調べる範囲（km）。これより沖は、これだけ離れているとみなす */
const OFFING = 12;
/** 港のまわり（km）。岸に近くて当たり前なので、代わりに航路からの距離（km）で選ぶ */
const HARBOR = 5;
const HARBOR_WIDTH = 1.5;
/** 船の速さの上限（km/h）。時刻表から出した速さの FASTER 倍がこれより速ければ、そちらを使う */
const MAX_SPEED = 50;
const FASTER = 1.5;
/** 航路からこれより離れた点は使わない（km）。近い点ほど信用する */
const FAR = 12;
/** 横へのずれは、進んだ距離のこの割合より急には変わらない */
const DRIFT = 0.3;
/** 測位の誤差（km） */
const NOISE = 0.7;
/** 航路からこれより近ければ、測位の誤差とみなして航路のままにする（km） */
const ON_ROUTE = 1.5;

const hours = (from: string, to: string) => minutes(from, to) / 60;

/** 点の間が長いと一番近い所を選べないので、0.5km ごとに点を足す */
function dense(route: Position[]) {
  return route.flatMap((p, i): Position[] => {
    const next = route[i + 1];
    if (!next) return [p];
    const parts = Math.max(1, Math.ceil(distance(p, next) / 0.5));
    return Array.from({ length: parts }, (_, part) => [p[0] + ((next[0] - p[0]) * part) / parts, p[1] + ((next[1] - p[1]) * part) / parts]);
  });
}

/** 岸までの距離（km）。OFFING より遠ければ OFFING */
async function shore(points: Position[], cache: string) {
  const spots = new Set(points.map((p) => `way[natural=coastline](around:${OFFING * 1000},${p[1].toFixed(2)},${p[0].toFixed(2)});`));
  const ways = await overpass(`[out:json][timeout:60];(${[...spots].join('')});out geom;`, cache);
  const coast = ways.flatMap(({ geometry = [] }) => dense(geometry.map(({ lon, lat }): Position => [lon, lat])));
  return (p: Position) => coast.reduce((least, q) => (Math.abs(q[1] - p[1]) * 111 < least ? Math.min(least, distance(p, q)) : least), OFFING);
}

export async function followFerry(scheduled: Position[], track: Fix[], start: string, end: string, cache: string): Promise<{ route: Position[]; used: number }> {
  if (track.length === 0) return { route: scheduled, used: 0 };
  const route = dense(scheduled);
  const along = [0];
  for (let i = 1; i < route.length; i++) along.push(along[i - 1]! + distance(route[i - 1]!, route[i]!));
  const whole = along.at(-1)!;

  const marks = track.map(({ time, at }) => {
    const i = route.reduce((best, p, j) => (distance(p, at) < distance(route[best]!, at) ? j : best), 0);
    const [here, before, after] = [route[i]!, route[Math.max(0, i - 3)]!, route[Math.min(route.length - 1, i + 3)]!];
    /** 進む向きの左なら正、右なら負 */
    const side = Math.sign((after[0] - before[0]) * (at[1] - here[1]) - (after[1] - before[1]) * (at[0] - here[0]));
    return { time, at, i, along: along[i]!, off: distance(at, here) * side };
  });
  const toShore = await shore(marks.flatMap(({ at, i }) => [at, route[i]!]), cache);
  const afloat = marks.filter(({ at, i, along, off }) => (Math.min(along, whole - along) <= HARBOR ? Math.abs(off) <= HARBOR_WIDTH : Math.abs(off) < FAR && toShore(at) >= ASHORE * toShore(route[i]!)));

  // つじつまの合う点のつながりのうち、数が多く、航路に近いものを選ぶ
  const speed = Math.max(MAX_SPEED, (whole / hours(start, end)) * FASTER);
  const chains: { score: number; before?: number }[] = [];
  for (const [j, mark] of afloat.entries()) {
    const worth = 1 - Math.abs(mark.off) / FAR;
    const chain: { score: number; before?: number } = { score: worth };
    for (const [i, last] of afloat.slice(0, j).entries()) {
      const ahead = mark.along - last.along;
      const fits = ahead > -0.3 && distance(last.at, mark.at) <= speed * hours(last.time, mark.time) + NOISE && Math.abs(mark.off - last.off) <= DRIFT * Math.max(ahead, 0) + NOISE;
      if (fits && chains[i]!.score + worth > chain.score) Object.assign(chain, { score: chains[i]!.score + worth, before: i });
    }
    chains.push(chain);
  }
  const pins = [];
  for (let i: number | undefined = chains.findIndex(({ score }) => score === Math.max(...chains.map((chain) => chain.score))); i !== undefined && i >= 0; i = chains[i]!.before) pins.unshift(afloat[i]!);

  // 選んだ点を通るようにずらす。間のずれは、なだらかにつなぐ
  const shifts = [{ i: 0, by: [0, 0] }];
  for (const { i, at, off } of pins) {
    if (i <= shifts.at(-1)!.i || i >= route.length - 1) continue;
    shifts.push({ i, by: Math.abs(off) < ON_ROUTE ? [0, 0] : [at[0] - route[i]![0], at[1] - route[i]![1]] });
  }
  shifts.push({ i: route.length - 1, by: [0, 0] });
  const moved = route.map((p, i): Position => {
    const next = Math.max(1, shifts.findIndex((shift) => shift.i >= i));
    const [a, b] = [shifts[next - 1]!, shifts[next]!];
    const t = (along[i]! - along[a.i]!) / (along[b.i]! - along[a.i]! || 1);
    return [p[0] + a.by[0]! + (b.by[0]! - a.by[0]!) * t, p[1] + a.by[1]! + (b.by[1]! - a.by[1]!) * t];
  });
  return { route: moved, used: pins.length };
}
