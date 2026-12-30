// 補正に使う地図の形。取り方（検索サーバー、地図タイル）が違っても、線の引き方と地名の付け方は同じにする
import type { findFlight, findUsual } from './flight';
import type { Mode, Position } from './geo';

/** 道や線路。同じ番号の点でつながる */
export interface Way {
  nodes: number[];
  geometry?: { lat: number; lon: number }[];
  /** OpenStreetMap のタグ */
  tags: Record<string, string>;
}
/** 名前のある場所。広いものは bounds、点は lat と lon に位置がある */
export interface Spot {
  lat?: number;
  lon?: number;
  bounds?: { minlat: number; minlon: number; maxlat: number; maxlon: number };
  tags: Record<string, string>;
}

type Search<F extends (at: any) => unknown> = (at: Omit<Parameters<F>[0], 'cache' | 'runways'>) => ReturnType<F>;

export interface Atlas {
  /** あとで ways を頼むことを、先に伝える。まとめて取っておける地図だけが持つ */
  prepare?(mode: Mode, via: Position[]): void;
  /** via のまわりの、その手段で通れる道 */
  ways(mode: Mode, via: Position[]): Promise<Way[]>;
  /** 立ち寄った所のまわりの、名前のある場所。前後の移動の手段に合う乗り場も含める */
  spots(stops: { at: Position; modes: Mode[] }[]): Promise<Spot[]>;
  /** 自宅のまわりの駅。自宅の位置が外から分からないよう、広い範囲をまとめて取る */
  stations(home: Position): Promise<Spot[]>;
  /** まわり（km）の海岸線 */
  coast(points: Position[], radius: number): Promise<Way[]>;
  /** 空港のまわりの滑走路。番号（ref）が付いている */
  runways(airport: Position): Promise<Way[]>;
  /** 飛行機の航跡。find はその日のその便、usual は同じ区間のいつもの道。その日の記録を引けない地図には、find がない */
  flights: { find?: Search<typeof findFlight>; usual: Search<typeof findUsual> };
}

/** 乗り物ごとの乗り場を探す範囲（m） */
export const TERMINAL_RADIUS: Partial<Record<Mode, number>> = { plane: 3000, ship: 1000, train: 700, bus: 150 };
/** 立ち寄った場所を探す範囲（m） */
export const NEARBY = 120;
/** 出発地と到着地のまわり（m）だけで使う、駅前や空港の構内の道 */
export const PREMISES = /^(service|footway|pedestrian)$/;
export const PREMISES_RADIUS = 900;
/** 滑走路を探す、空港からの範囲（m） */
export const RUNWAYS = 5000;
/** 手段ごとに使う道（OpenStreetMap の highway） */
const DRIVING = 'motorway|motorway_link|trunk|trunk_link|primary|primary_link|secondary|tertiary';
export const ROADS: Partial<Record<Mode, string>> = {
  walk: 'trunk|primary|secondary|tertiary|unclassified|residential|cycleway|footway|pedestrian|path|steps|track',
  bike: 'trunk|primary|secondary|tertiary|unclassified|residential|cycleway',
  bus: DRIVING,
  car: DRIVING,
  taxi: DRIVING,
};
