import type { Leg } from './data';

/**
 * 地図で最初に見せる区間。共有のボタンの絵も、これに合わせる。飛行機に合わせると現地の動きが点になるので、飛行機の日は、
 * 飛行機で区切った地上の移動のうち、一番長い時間動いた所に合わせる
 */
export function focusOf<T extends Pick<Leg, 'mode' | 'start' | 'end'>>(legs: T[]): T[] {
  if (legs.every(({ mode }) => mode !== 'plane')) return legs;
  const groups: T[][] = [[]];
  for (const leg of legs) {
    if (leg.mode === 'plane') groups.push([]);
    else groups.at(-1)!.push(leg);
  }
  const moving = (group: T[]) => group.reduce((sum, { start, end }) => sum + Date.parse(end) - Date.parse(start), 0);
  const longest = groups.reduce((a, b) => (moving(b) > moving(a) ? b : a));
  return longest.length ? longest : legs;
}
