import type { Leg, TimelineData } from './data';
import type { Mode } from './modes';

// 時刻の並びの組み立て。上から順に出す行（着いた所と、移動）にする。見た目は TimelineItinerary.astro で決める

/** これより短い移動（km）は小さく出し、この数以上続いたら1行にまとめる。行程が長い日でも、主な移動が見渡せるように */
const SHORT = 2;
const FOLD = 3;

export type Row =
  | { kind: 'stop'; time: string; name: string; /** 着いた所からそのまま次へ動いた時刻 */ departs?: string }
  | { kind: 'move'; /** legs の何番目か */ leg: number; mode: Mode; distance: string; duration: string; /** 小さく出す */ short: boolean }
  | { kind: 'fold'; modes: Mode[]; count: number; distance: string; rows: Row[] };

const dayFormat = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', weekday: 'short', timeZone: 'UTC' });
export const clock = (time: string) => time.slice(11).replace(/^0/, '');

/** 時差のある移動では正しい所要時間にならないので、同じ時刻帯の記録だけを前提にする */
const durationOf = ({ start, end }: Leg) => {
  const minutes = (Date.parse(`${end}Z`) - Date.parse(`${start}Z`)) / 60_000;
  const [h, m] = [Math.floor(minutes / 60), minutes % 60];
  return [h && `${h}時間`, m && `${m}分`].filter(Boolean).join('');
};

const distanceOf = (km: number) => (km < 1 ? `${Math.round(km * 1000)}m` : `${km.toLocaleString('ja-JP', { maximumFractionDigits: 1 })}km`);

/** 地名を Google マップで開く。地名は、検索してその場所が出る正式な名前で書く */
export const mapUrl = (name: string) => `https://www.google.com/maps/search/?${new URLSearchParams({ api: '1', query: name })}`;

export function buildDays({ legs }: TimelineData) {
  const rowsOf = (leg: Leg, i: number): Row[] => {
    const sameDay = (other?: Leg) => other?.start.slice(0, 10) === leg.start.slice(0, 10);
    const [previous, next] = [legs[i - 1], legs[i + 1]];
    const rows: Row[] = [];
    // 着いた所からそのまま次へ動いたときは、地名を2回書かない
    if (!(sameDay(previous) && previous?.to === leg.from)) rows.push({ kind: 'stop', time: clock(leg.start), name: leg.from });
    rows.push({ kind: 'move', leg: i, mode: leg.mode, distance: distanceOf(leg.km), duration: durationOf(leg), short: leg.km < SHORT });
    rows.push({ kind: 'stop', time: clock(leg.end), name: leg.to, departs: sameDay(next) && next?.from === leg.to && next.start !== leg.end ? clock(next.start) : undefined });
    return rows;
  };

  /** 短い移動の続きを、最初の移動から最後の移動までまとめる。前後の場所と時刻は外に残す */
  const fold = (rows: Row[]): Row[] => {
    // 短い移動しかない日は、それが主な移動なのでまとめない
    if (rows.every((row) => row.kind !== 'move' || legs[row.leg]!.km < SHORT)) return rows;
    const folded: Row[] = [];
    for (let i = 0; i < rows.length; ) {
      const run: Leg[] = [];
      let end = i;
      for (let j = i; j < rows.length; j++) {
        const row = rows[j]!;
        if (row.kind !== 'move') continue;
        if (legs[row.leg]!.km >= SHORT) break;
        run.push(legs[row.leg]!);
        end = j;
      }
      if (rows[i]!.kind === 'move' && run.length >= FOLD) {
        folded.push({ kind: 'fold', modes: run.map(({ mode }) => mode), count: run.length, distance: distanceOf(run.reduce((sum, { km }) => sum + km, 0)), rows: rows.slice(i, end + 1) });
        i = end + 1;
      } else folded.push(rows[i++]!);
    }
    return folded;
  };

  const rows = legs.map((leg, i) => ({ date: leg.start.slice(0, 10), rows: rowsOf(leg, i) }));
  return Object.entries(Object.groupBy(rows, ({ date }) => date)).map(([date, parts = []]) => ({
    date,
    label: dayFormat.format(new Date(date)),
    rows: fold(parts.flatMap((part) => part.rows)),
  }));
}
