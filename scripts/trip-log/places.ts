// 移動の境目の場所に、名前を付ける。OpenStreetMap の、まわりの駅、空港、港、バス停、店、施設から選ぶ
import { overpass, type Spot } from './overpass';
import { distance, type Mode, type Position } from './geo';

export interface Stop {
  at: Position;
  /** 前後の移動の手段 */
  modes: Mode[];
  /** いた時間（時間）。通り過ぎただけなら 0 */
  hours: number;
  /** 夜をまたいだか */
  night: boolean;
}
export interface Place {
  /** まわりに名前のある場所がなければ undefined */
  name?: string;
  at: Position;
  /** 決め手が弱いときの、ほかの候補。空なら自信がある */
  others: string[];
}

/** 乗り物ごとの乗り場と、探す範囲（m）。上にあるものほど優先する。exact なら、いた位置でなく乗り場の位置を使う */
const TERMINALS: { mode: Mode; radius: number; filter: string; exact: boolean; is: (tags: Record<string, string>) => boolean }[] = [
  { mode: 'plane', radius: 3000, filter: 'nwr[aeroway=aerodrome][name]', exact: false, is: (tags) => tags.aeroway === 'aerodrome' },
  { mode: 'ship', radius: 1000, filter: 'nwr[amenity=ferry_terminal][name]', exact: false, is: (tags) => tags.amenity === 'ferry_terminal' },
  { mode: 'train', radius: 700, filter: 'node[railway~"^(station|halt)$"][name]', exact: true, is: (tags) => /^(station|halt)$/.test(tags.railway ?? '') },
  { mode: 'bus', radius: 150, filter: 'node[highway=bus_stop][name]', exact: true, is: (tags) => tags.highway === 'bus_stop' },
];
/** 立ち寄った場所を探す範囲（m） */
const NEARBY = 120;
const SPOTS = ['amenity', 'shop', 'tourism', 'leisure', 'historic', 'railway', 'aeroway', 'man_made', 'natural'].map((key) => `nwr[${key}][name]`);
/** 場所の名前としては使わないもの */
const NOISE = /^(parking|bicycle_parking|parking_entrance|parking_space|bench|toilets|vending_machine|atm|post_box|recycling|artwork|information|tree|taxi|coastline|charging_station|telephone|shelter)$/;
/** この距離（km）より近ければ、もう名前の決まった場所と同じとみなす */
const SAME = 0.15;
/** これより近ければ、まわりに何があっても同じ場所（km） */
const HERE = 0.03;
/** これより近い場所があり、次に近い場所ともこれだけ差があれば、決まり（km） */
const CLEAR = 0.02;
/** 用があったとは限らない、短い滞在（時間） */
const BRIEF = 0.4;
/** 駅からこれより近く（km）、これより短い（時間）立ち寄りは、中の店でなく駅の名前にする */
const AT_STATION = 0.1;
const PASSING = 1;

/** 線路や滑走路にも名前があるが、場所ではないので除く */
const BOARDING = /^(station|halt|aerodrome|terminal)$/;
const boarding = (kind?: string) => (kind && BOARDING.test(kind) ? kind : undefined);
const kindOf = (tags: Record<string, string>) => tags.amenity ?? tags.shop ?? tags.tourism ?? tags.leisure ?? tags.historic ?? boarding(tags.railway) ?? boarding(tags.aeroway) ?? tags.man_made ?? tags.natural ?? '';
const LODGING = /^(hotel|hostel|guest_house|motel|ryokan|internet_cafe|camp_site)$/;
const EATING = /^(restaurant|cafe|fast_food|bar|pub|izakaya|food_court)$/;

/** 広い場所は、その端までの距離。中にいれば 0 */
const away = (p: Position, { lat, lon, bounds: b }: Spot) => (b ? distance(p, [Math.min(Math.max(p[0], b.minlon), b.maxlon), Math.min(Math.max(p[1], b.minlat), b.maxlat)]) : distance(p, [lon!, lat!]));
const centre = ({ lat, lon, bounds: b }: Spot): Position => (b ? [(b.minlon + b.maxlon) / 2, (b.minlat + b.maxlat) / 2] : [lon!, lat!]);

const title = ({ tags }: Spot) => {
  const name = tags.name!;
  // 正式な名前より、ふだん呼ぶ名前のほうが短い（東京国際空港は羽田空港）
  if (tags.aeroway === 'aerodrome') return [name, ...[tags.alt_name, tags['alt_name:ja'], tags.short_name, tags['short_name:ja']].flatMap((names) => names?.split(';') ?? [])].filter((other) => /(空港|airport)$/i.test(other)).sort((a, b) => a.length - b.length)[0] ?? name;
  // 日本語で読む地名にだけ「駅」「バス停」を添える。ほかの言葉では、その土地の呼び名のままが探しやすい
  const japanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(name);
  if (/^(station|halt)$/.test(tags.railway ?? '')) return japanese && !/[駅停]$/.test(name) ? `${name}駅` : name;
  if (tags.highway === 'bus_stop') return japanese ? `${name} バス停` : name;
  return tags.branch && !name.includes(tags.branch) ? `${name} ${tags.branch}` : name;
};

/** いた時間に合う場所ほど近いものとして扱う（km） */
function fit(spot: Spot, { at, hours, night }: Stop) {
  const kind = kindOf(spot.tags);
  // 近さは、入口や看板の位置でなく、建物や敷地で測る。広い敷地にはどこからでも近いので、中心からの距離も少し見る
  let far = away(at, spot) + Math.min(0.05, distance(at, centre(spot)) * 0.2);
  if (LODGING.test(kind)) far += night ? -0.05 : 0.03;
  else if (night) far += 0.05;
  if (EATING.test(kind) && hours >= BRIEF && hours <= 4) far -= 0.015;
  return far;
}

/** 乗り降りした駅や空港など */
function terminalOf(stop: Stop, spots: Spot[]) {
  for (const { mode, radius, exact, is } of TERMINALS) {
    // 用があって寄った所は、バス停でなくその場所の名前にする
    if (!stop.modes.includes(mode) || (mode === 'bus' && stop.hours > 0)) continue;
    const [spot] = spots.filter((spot) => is(spot.tags) && away(stop.at, spot) <= radius / 1000).sort((a, b) => away(stop.at, a) - away(stop.at, b));
    if (spot) return { mode, exact, spot };
  }
  return undefined;
}

/** 立ち寄った場所 */
function spotOf(stop: Stop, spots: Spot[], known: { name: string; at: Position }[]): Place {
  const [same] = known.map(({ name, at }) => ({ name, far: distance(at, stop.at) })).sort((a, b) => a.far - b.far);
  if (same && same.far < HERE) return { name: same.name, at: stop.at, others: [] };
  const found = spots
    .filter(({ tags }) => kindOf(tags) && !NOISE.test(kindOf(tags)))
    .filter((spot) => away(stop.at, spot) <= NEARBY / 1000)
    .map((spot) => ({ name: title(spot), far: fit(spot, stop) }))
    .sort((a, b) => a.far - b.far);
  const [first, second] = found.filter(({ name }, i) => found.findIndex((other) => other.name === name) === i);
  const clear = !!first && first.far < CLEAR;
  const [station] = stop.hours < PASSING ? spots.filter(({ tags }) => /^(station|halt)$/.test(tags.railway ?? '')).map((spot) => ({ name: title(spot), far: away(stop.at, spot) })).sort((a, b) => a.far - b.far) : [];
  const name = station && station.far <= AT_STATION ? station.name : same && same.far < SAME && (stop.hours < BRIEF || !clear) ? same.name : first?.name;
  const sure = name === first?.name && clear && (!second || second.far - first.far > CLEAR);
  return { name, at: stop.at, others: sure ? [] : [...new Set(found.map((other) => other.name))].filter((other) => other !== name).slice(0, 3) };
}

export async function namePlaces(stops: Stop[], cache: string): Promise<Place[]> {
  const around = ([lng, lat]: Position, radius: number) => `(around:${radius},${lat},${lng});`;
  const parts = stops.flatMap(({ at, modes }) => [
    ...TERMINALS.filter(({ mode }) => modes.includes(mode)).map(({ radius, filter }) => filter + around(at, radius)),
    ...SPOTS.map((filter) => filter + around(at, NEARBY)),
  ]);
  const spots = (await overpass<Spot>(`[out:json][timeout:60];(${[...new Set(parts)].join('')});out body bb qt;`, cache)).filter(({ tags }) => tags?.name);

  const places: Place[] = [];
  /** 名前の決まった場所。戻ってきたときや、そばを通ったときは、同じ名前にする */
  const known: { name: string; at: Position }[] = [];
  for (const [i, stop] of stops.entries()) {
    const found = terminalOf(stop, spots);
    if (!found) continue;
    const name = title(found.spot);
    places[i] = { name, at: found.exact ? centre(found.spot) : stop.at, others: [] };
    // バス停は、そこで降りたときだけの名前にする。店や宿の名前のほうが分かりやすい
    if (found.mode !== 'bus') known.push({ name, at: stop.at }, { name, at: centre(found.spot) });
  }
  // 残りは、長くいた所から決める
  for (const [i, stop] of [...stops.entries()].sort(([, a], [, b]) => b.hours - a.hours)) {
    if (places[i]) continue;
    places[i] = spotOf(stop, spots, known);
    if (stop.hours > 0 && places[i].name) known.push({ name: places[i].name, at: stop.at });
  }
  return places;
}

/** 自宅から一番近い駅。自宅の位置を外へ送らないよう、約20km 四方の駅を取ってきて、手元で選ぶ */
export async function nearestStation(home: Position, cache: string): Promise<Place | undefined> {
  const [west, south] = home.map((n) => Math.floor(n * 10) / 10) as Position;
  const stations = await overpass<Spot>(`[out:json][timeout:60];node[railway=station][name](${(south - 0.05).toFixed(2)},${(west - 0.05).toFixed(2)},${(south + 0.15).toFixed(2)},${(west + 0.15).toFixed(2)});out body;`, cache);
  const nearest = stations.sort((a, b) => away(home, a) - away(home, b))[0];
  return nearest && { name: title(nearest), at: centre(nearest), others: [] };
}
