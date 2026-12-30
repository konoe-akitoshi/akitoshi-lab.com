import type { Map } from 'maplibre-gl';
import type { Leg } from '../data';
import { clock } from '../itinerary';
import { element, overlap, pointsAlong, type Box, type LivePhoto } from './shared';
import { openViewer } from './viewer';
import type { Screen } from '../screen';

/** 写真の置き場所を選ぶときの嫌さ。大きいほど避ける（撮った場所から遠い、枠の外、道筋の上、ほかのものの上） */
const COST = { far: 0.35, outside: 60, route: 22, overlap: 1.2 };

/** 写真を載せる。近いものは1枚にまとめ、道筋や地名に重ならない所へ、撮った場所から引き出して置く */
export function placePhotos(map: Map, box: HTMLElement, legs: Leg[], photos: LivePhoto[], labels: HTMLElement[], screen: Screen) {
  if (photos.length === 0) return;
  const layer = element('div', { className: 'pins' });
  box.append(layer);

  const arrange = () => {
    const width = box.clientWidth;
    const height = box.clientHeight - screen.covered;
    // 大きさは CSS が決めるので、1枚置いて測る
    const size = layer.appendChild(element('span', { className: 'pin' })).offsetWidth;

    const groups: { x: number; y: number; photos: number[] }[] = [];
    photos.forEach(({ at }, i) => {
      const { x, y } = map.project(at);
      if (x < 4 || y < 4 || x > width - 4 || y > height - 4) return;
      const near = groups.find((group) => Math.hypot(group.x - x, group.y - y) < size * 0.82);
      if (near) near.photos.push(i);
      else groups.push({ x, y, photos: [i] });
    });

    const origin = box.getBoundingClientRect();
    const taken = [...labels.filter((label) => label.style.visibility !== 'hidden'), ...box.querySelectorAll('.tools, .credit, .inset')].map((node): Box => {
      const { left, top, right, bottom } = node.getBoundingClientRect();
      return [left - origin.left, top - origin.top, right - origin.left, bottom - origin.top];
    });
    const line = pointsAlong(map, legs);

    // まわりの候補を全部試し、重なりが一番少なく、撮った場所に近い所を選ぶ
    const placed = groups.map((group) => {
      let best = { cost: Infinity, at: [0, 0, 0, 0] as Box };
      for (const reach of [0.95, 1.25, 1.6, 2.1]) {
        for (let turn = 0; turn < 16; turn++) {
          const angle = (turn / 8) * Math.PI;
          const left = group.x + Math.cos(angle) * reach * size - size / 2;
          const top = group.y + Math.sin(angle) * reach * size - size / 2;
          const at: Box = [left, top, left + size, top + size];
          const outside = Math.max(0, 6 - left, 6 - top, at[2] + 8 - width, at[3] + 8 - height);
          const crossing = line.filter(([x, y]) => x > left - 5 && x < at[2] + 5 && y > top - 5 && y < at[3] + 5).length;
          const cost = reach * size * COST.far + outside * COST.outside + crossing * COST.route + taken.reduce((sum, other) => sum + overlap(at, other, 5) * COST.overlap, 0);
          if (cost < best.cost) best = { cost, at };
        }
      }
      taken.push(best.at);
      return { ...group, left: best.at[0], top: best.at[1] };
    });

    const lines = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    lines.innerHTML = placed
      .map(({ x, y, left, top }) => {
        const d = `M${x} ${y}L${left + size / 2} ${top + size / 2}`;
        return `<path d="${d}" stroke="#fff" stroke-width="4"/><path d="${d}" stroke="var(--ink)" stroke-width="1.5"/><circle cx="${x}" cy="${y}" r="4" fill="var(--ink)" stroke="#fff" stroke-width="1.5"/>`;
      })
      .join('');
    layer.replaceChildren(
      lines,
      ...placed.map((group) => {
        const top = group.photos.find((i) => photos[i]!.cover) ?? group.photos[0]!;
        const { alt, time, thumb } = photos[top]!;
        const others = group.photos.length - 1;
        const pin = element('button', { type: 'button', className: 'pin' }, element('img', { src: thumb, alt: '', width: 120, height: 120 }));
        pin.setAttribute('aria-label', `${time ? `${clock(time)} ` : ''}${alt}${others ? `、ほか${others}枚` : ''}`);
        pin.style.left = `${group.left}px`;
        pin.style.top = `${group.top}px`;
        if (others) pin.append(element('span', { textContent: String(others + 1) }));
        pin.addEventListener('click', () => openViewer(box, screen, group.photos.map((i) => photos[i]!), group.photos.indexOf(top), pin));
        return pin;
      }),
    );
  };

  map.on('movestart', () => (layer.style.visibility = 'hidden'));
  map.on('moveend', () => {
    arrange();
    layer.style.visibility = '';
  });
  arrange();
}
