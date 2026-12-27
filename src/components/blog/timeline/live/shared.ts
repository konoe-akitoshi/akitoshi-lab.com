import type { Map } from 'maplibre-gl';
import type { Leg, Position } from '../data';

// 動く地図の部品どうしで使うもの

export interface LivePhoto {
  alt: string;
  time?: string;
  cover: boolean;
  at: Position;
  thumb: string;
  src: string;
}
export interface LiveData {
  legs: Leg[];
  photos: LivePhoto[];
}

/** 画面の上の四角（px） */
export type Box = [left: number, top: number, right: number, bottom: number];

export const element = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

/** 重なっている広さ */
export const overlap = (a: Box, b: Box, gap = 0) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]) + gap) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]) + gap);

/** 画面の上の道筋を、約7px おきの点にする。重なりを調べるのに使う */
export function pointsAlong(map: Map, legs: Leg[]) {
  const line: [number, number][] = [];
  for (const { path } of legs) {
    const points = path.map((point) => map.project(point));
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1]!, points[i]!];
      const steps = Math.min(200, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 7));
      for (let step = 0; step < steps; step++) line.push([a.x + ((b.x - a.x) * step) / steps, a.y + ((b.y - a.y) * step) / steps]);
    }
  }
  return line;
}
