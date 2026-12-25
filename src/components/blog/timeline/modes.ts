/** 移動手段。line は線の描き方で、地図と行程で同じにする（self: 自分の力で進んだ / ride: 乗り物 / plane: 飛行機） */
export const modes = {
  walk: { label: '徒歩', line: 'self' },
  bike: { label: '自転車', line: 'self' },
  train: { label: '列車', line: 'ride' },
  bus: { label: 'バス', line: 'ride' },
  car: { label: '車', line: 'ride' },
  ship: { label: '船', line: 'ride' },
  plane: { label: '飛行機', line: 'plane' },
} as const;

export type Mode = keyof typeof modes;
export const modeNames = Object.keys(modes) as [Mode, ...Mode[]];
