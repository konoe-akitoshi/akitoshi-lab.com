// 位置の記録から、旅のログを作る部品。使い方は README.md
export { readGoogle } from './google';
export { buildLog, type Leg, type Log, type Records, type Stay, type Trip } from './trip';
export { draw, type Drawn, type Move } from './route';
export { namePlaces, type Place, type Stop } from './places';
export { format, toGeoJSON } from './geojson';
export { distance, round, type Fix, type Mode, type Position } from './geo';
