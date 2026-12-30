// 移動の境目の場所に、名前を付ける。OpenStreetMap の、まわりの駅、空港、港、バス停、店、施設から選ぶ
import { AREAS, away, NEARBY, TERMINALS, TERMINAL_RADIUS, type Atlas, type Spot } from './atlas';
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
  /** 場所の名前がなく、地区の名前で代えた */
  area?: boolean;
}

/** 上にある乗り場ほど優先する。exact なら、いた位置でなく乗り場の位置を使う */
const ORDER: { mode: Mode; exact: boolean }[] = [{ mode: 'plane', exact: false }, { mode: 'ship', exact: false }, { mode: 'train', exact: true }, { mode: 'bus', exact: true }];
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

const centre = ({ lat, lon, bounds: b }: Spot): Position => (b ? [(b.minlon + b.maxlon) / 2, (b.minlat + b.maxlat) / 2] : [lon!, lat!]);

const JAPANESE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const title = ({ tags }: Spot) => {
  const name = tags.name!;
  // 正式な名前より、ふだん呼ぶ名前のほうが短い（東京国際空港は羽田空港）
  if (TERMINALS.plane!(tags)) return [name, ...[tags.alt_name, tags['alt_name:ja'], tags.short_name, tags['short_name:ja']].flatMap((names) => names?.split(';') ?? [])].filter((other) => /(空港|airport)$/i.test(other)).sort((a, b) => a.length - b.length)[0] ?? name;
  // 日本語で読む地名にだけ「駅」「バス停」を添える。ほかの言葉では、その土地の呼び名のままが探しやすい
  const japanese = JAPANESE.test(name);
  if (TERMINALS.train!(tags)) return japanese && !/[駅停]$/.test(name) ? `${name}駅` : name;
  if (TERMINALS.bus!(tags)) return japanese ? `${name} バス停` : name;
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
  for (const { mode, exact } of ORDER) {
    // 用があって寄った所は、バス停でなくその場所の名前にする
    if (!stop.modes.includes(mode) || (mode === 'bus' && stop.hours > 0)) continue;
    const [spot] = spots.filter((spot) => TERMINALS[mode]!(spot.tags) && away(stop.at, spot) <= TERMINAL_RADIUS[mode]! / 1000).sort((a, b) => away(stop.at, a) - away(stop.at, b));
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
  const [station] = stop.hours < PASSING ? spots.filter(({ tags }) => TERMINALS.train!(tags)).map((spot) => ({ name: title(spot), far: away(stop.at, spot) })).sort((a, b) => a.far - b.far) : [];
  const name = station && station.far <= AT_STATION ? station.name : same && same.far < SAME && (stop.hours < BRIEF || !clear) ? same.name : first?.name;
  const sure = name === first?.name && clear && (!second || second.far - first.far > CLEAR);
  return { name, at: stop.at, others: sure ? [] : [...new Set(found.map((other) => other.name))].filter((other) => other !== name).slice(0, 3) };
}

/** 名前のある場所がないとき、どのあたりか */
function areaOf({ at }: Stop, areas: Spot[]): Place {
  const [near] = areas.map((area) => ({ name: area.tags.name!, far: away(at, area) / AREAS[area.tags.place!]! })).sort((a, b) => a.far - b.far);
  if (!near) return { at, others: [] };
  return { name: JAPANESE.test(near.name) ? `${near.name}付近` : near.name, at, others: [], area: true };
}

export async function namePlaces(stops: Stop[], atlas: Atlas): Promise<Place[]> {
  const spots = (await atlas.spots(stops)).filter(({ tags }) => tags?.name);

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
    const spot = spotOf(stop, spots, known);
    places[i] = spot;
    if (stop.hours > 0 && spot.name) known.push({ name: spot.name, at: stop.at });
  }
  const nameless = stops.filter((_, i) => !places[i]!.name);
  if (!nameless.length) return places;
  const areas = await atlas.areas(nameless.map(({ at }) => at));
  return places.map((place, i) => (place.name ? place : areaOf(stops[i]!, areas)));
}

/** 自宅から一番近い駅。自宅の位置を外へ送らないよう、広い範囲の駅を取ってきて、手元で選ぶ */
export async function nearestStation(home: Position, atlas: Atlas): Promise<Place | undefined> {
  const nearest = (await atlas.stations(home)).sort((a, b) => away(home, a) - away(home, b))[0];
  return nearest && { name: title(nearest), at: centre(nearest), others: [] };
}
