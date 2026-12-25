import { goalOf, type Leg, type Photo, type TimelineData } from './data';
import type { Mode } from './modes';

// 時刻の並びの組み立て。上から順に出す行（着いた所と、移動）にする。見た目は TimelineItinerary.astro で決める

export type Row =
  | { kind: 'stop'; time: string; name: string; isGoal: boolean; /** 着いた所からそのまま次へ動いた時刻 */ departs?: string; photos: Photo[] }
  | { kind: 'move'; mode: Mode; km: number; duration: string; photos: Photo[] };

const dayFormat = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', weekday: 'short', timeZone: 'UTC' });
const clock = (time: string) => time.slice(11).replace(/^0/, '');

/** 時差のある移動では正しい所要時間にならないので、同じ時刻帯の記録だけを前提にする */
const durationOf = ({ start, end }: Leg) => {
  const minutes = (Date.parse(`${end}Z`) - Date.parse(`${start}Z`)) / 60_000;
  const [h, m] = [Math.floor(minutes / 60), minutes % 60];
  return [h && `${h}時間`, m && `${m}分`].filter(Boolean).join('');
};

export function buildDays({ legs, photos }: TimelineData) {
  const goal = goalOf(legs);
  // 写真は、撮った時刻にしていたこと（移動中か、着いた先にいたか）の行に付ける
  const photosWhere = (test: (time: string) => boolean) => photos.filter(({ time }) => test(time));

  const rowsOf = (leg: Leg, i: number): Row[] => {
    const previous = legs[i - 1];
    const next = legs[i + 1];
    const sameDay = (other?: Leg) => other?.start.slice(0, 10) === leg.start.slice(0, 10);
    const rows: Row[] = [];
    // 着いた所からそのまま次へ動いたときは、地名を2回書かない
    if (!(sameDay(previous) && previous?.to === leg.from)) {
      rows.push({ kind: 'stop', time: clock(leg.start), name: leg.from, isGoal: false, photos: previous ? [] : photosWhere((time) => time < leg.start) });
    }
    rows.push({ kind: 'move', mode: leg.mode, km: leg.km, duration: durationOf(leg), photos: photosWhere((time) => time >= leg.start && time < leg.end) });
    rows.push({
      kind: 'stop',
      time: clock(leg.end),
      name: leg.to,
      isGoal: leg === goal,
      departs: sameDay(next) && next?.from === leg.to ? clock(next.start) : undefined,
      photos: photosWhere((time) => time >= leg.end && (!next || time < next.start)),
    });
    return rows;
  };

  const rows = legs.map((leg, i) => ({ date: leg.start.slice(0, 10), rows: rowsOf(leg, i) }));
  return Object.entries(Object.groupBy(rows, ({ date }) => date)).map(([date, parts = []]) => ({
    date,
    label: dayFormat.format(new Date(date)),
    rows: parts.flatMap((part) => part.rows),
  }));
}
