/** 移動手段。色は地図の線と時刻の並びで同じにする。白地と地図の地の両方で読める濃さにする */
export const modes = {
  walk: { label: '徒歩', color: '#96620f' },
  bike: { label: '自転車', color: '#c8432b' },
  train: { label: '列車', color: '#2a5b82' },
  bus: { label: 'バス', color: '#3f7048' },
  car: { label: '車', color: '#6a4f86' },
  taxi: { label: 'タクシー', color: '#6a4f86' },
  ship: { label: '船', color: '#0f6b6b' },
  plane: { label: '飛行機', color: '#46545a' },
} as const;

export type Mode = keyof typeof modes;
export const modeNames = Object.keys(modes) as [Mode, ...Mode[]];
