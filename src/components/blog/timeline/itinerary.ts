import type { Leg, TimelineData } from './data';
import type { Mode } from './modes';

// 時刻の並びの組み立て。旅の始めから終わりまでを1本の線にして、上から順に出す行にする。見た目は TimelineRows.astro で決める

/**
 * その旅で一番長い移動の、この割合に届かない移動が続いたら、1行にまとめる。読む前の人に、旅の大きな流れが見えるように。
 * 島の5kmと北海道の5kmでは重みが違うので、何km とは決めない
 */
const SMALL = 1 / 10;

export type Row =
  | { kind: 'stop'; time: string; name: string; /** 着いた所からそのまま次へ動いた時刻 */ departs?: string }
  | { kind: 'move'; /** legs の何番目か */ leg: number; mode: Mode; distance: string; duration: string }
  | { kind: 'date'; date: string; label: string; /** 日付が変わったあとに動き出した時刻 */ departs?: string; /** 線の色。途中で日付が変わった移動か、次の移動 */ mode?: Mode }
  | { kind: 'fold'; modes: Mode[]; distance: string; /** 途中で寄った所の数。同じ所は1つに数える */ places: number; rows: Row[] };

const dayFormat = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', timeZone: 'UTC' });
const dayOf = (time: string) => time.slice(0, 10);
export const clock = (time: string) => time.slice(11).replace(/^0/, '');

/** 時差のある移動では正しい所要時間にならないので、同じ時刻帯の記録だけを前提にする */
const durationOf = ({ start, end }: Leg) => {
  const minutes = (Date.parse(`${end}Z`) - Date.parse(`${start}Z`)) / 60_000;
  const [h, m] = [Math.floor(minutes / 60), minutes % 60];
  return [h && `${h}時間`, m && `${m}分`].filter(Boolean).join('');
};

const distanceOf = (km: number) => (km < 1 ? `${Math.round(km * 1000)}m` : `${km.toLocaleString('ja-JP', { maximumFractionDigits: km < 10 ? 1 : 0 })}km`);

/** 地名を Google マップで開く。地名は、検索してその場所が出る正式な名前で書く */
export const mapUrl = (name: string) => `https://www.google.com/maps/search/?${new URLSearchParams({ api: '1', query: name })}`;

export function buildRows({ legs }: TimelineData): Row[] {
  // 飛行機と比べると、現地の動きがどれも小さくなってしまう
  const longest = Math.max(...legs.filter(({ mode }) => mode !== 'plane').map(({ km }) => km));
  const isSmall = ({ mode, km }: Leg) => mode !== 'plane' && km < longest * SMALL;

  const rows: Row[] = [];
  let today = dayOf(legs[0]!.start);
  const dateRow = (extra?: { departs?: string; mode?: Mode }): Row => ({ kind: 'date', date: today, label: dayFormat.format(new Date(today)), ...extra });
  /** 日付が変わっていたら、線の途中に日付を置く */
  const turn = (time: string, extra?: { departs?: string; mode?: Mode }) => {
    if (dayOf(time) === today) return;
    today = dayOf(time);
    rows.push(dateRow(extra));
  };

  if (dayOf(legs.at(-1)!.end) !== today) rows.push(dateRow());
  for (const [i, leg] of legs.entries()) {
    const next = legs[i + 1];
    // 着いた所からそのまま次へ動いたときは、地名を2回書かない
    if (legs[i - 1]?.to !== leg.from) {
      turn(leg.start);
      rows.push({ kind: 'stop', time: clock(leg.start), name: leg.from });
    }
    rows.push({ kind: 'move', leg: i, mode: leg.mode, distance: distanceOf(leg.km), duration: durationOf(leg) });
    turn(leg.end, { mode: leg.mode });
    const departs = next?.from === leg.to && next.start !== leg.end ? clock(next.start) : undefined;
    const overnight = departs && dayOf(next!.start) !== today;
    rows.push({ kind: 'stop', time: clock(leg.end), name: leg.to, departs: overnight ? undefined : departs });
    if (overnight) turn(next!.start, { departs, mode: next!.mode });
  }
  return fold(rows, legs, isSmall);
}

/** 小さな移動の続きを、最初の移動から最後の移動までまとめる。前後の場所と時刻、日付の変わり目、記録が途切れた所は外に残す */
function fold(rows: Row[], legs: Leg[], isSmall: (leg: Leg) => boolean): Row[] {
  const folded: Row[] = [];
  for (let i = 0; i < rows.length; ) {
    const run: Leg[] = [];
    let end = i;
    for (let j = i; j < rows.length; j++) {
      const row = rows[j]!;
      if (row.kind === 'date' || (row.kind === 'move' && !isSmall(legs[row.leg]!))) break;
      if (row.kind === 'stop' && rows[j + 1]?.kind === 'stop') break;
      if (row.kind !== 'move') continue;
      run.push(legs[row.leg]!);
      end = j;
    }
    if (rows[i]!.kind === 'move' && run.length > 1) {
      const inside = rows.slice(i, end + 1);
      folded.push({
        kind: 'fold',
        modes: run.map(({ mode }) => mode),
        distance: distanceOf(run.reduce((sum, { km }) => sum + km, 0)),
        places: new Set(inside.flatMap((row) => (row.kind === 'stop' ? [row.name] : []))).size,
        rows: inside,
      });
      i = end + 1;
    } else folded.push(rows[i++]!);
  }
  return folded;
}
