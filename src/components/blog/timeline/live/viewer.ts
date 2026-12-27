import { clock } from '../itinerary';
import { element, type LivePhoto } from './shared';

/** 押した写真を、地図の枠の中で大きく見せる */
export function openViewer(box: HTMLElement, photos: LivePhoto[], first: number, opener: HTMLElement) {
  let current = first;
  const image = element('img');
  const caption = element('span');
  caption.setAttribute('aria-live', 'polite');
  const link = element('a', { textContent: '本文で見る' });
  const button = (label: string, sign: string, onclick: () => void) => {
    const node = element('button', { type: 'button', textContent: sign, title: label, onclick });
    node.setAttribute('aria-label', label);
    return node;
  };
  const show = (index: number) => {
    current = (index + photos.length) % photos.length;
    const { src, alt, time } = photos[current]!;
    Object.assign(image, { src, alt });
    caption.textContent = [time && clock(time), photos.length > 1 && `${current + 1} / ${photos.length}`].filter(Boolean).join('　');
    // Markdown の写真には id を付けられないので、説明が同じ写真を探して、飛び先の id を付ける
    const target = [...document.querySelectorAll<HTMLImageElement>('.article-body img')].find((other) => other.alt === alt);
    if (target) target.id = `photo-${current}`;
    link.hidden = !target;
    link.href = `#photo-${current}`;
  };
  const close = () => {
    viewer.remove();
    if (opener.isConnected) opener.focus();
  };
  const closer = button('閉じる', '×', close);
  const steps = photos.length > 1 ? [button('前の写真', '‹', () => show(current - 1)), button('次の写真', '›', () => show(current + 1))] : [];
  const viewer = element('div', { className: 'viewer' }, image, element('div', {}, ...steps, caption, link, closer));
  viewer.setAttribute('role', 'group');
  viewer.setAttribute('aria-label', '写真');
  viewer.addEventListener('keydown', ({ key }) => {
    if (key === 'Escape') close();
    if (key === 'ArrowLeft') show(current - 1);
    if (key === 'ArrowRight') show(current + 1);
  });
  show(first);
  box.append(viewer);
  closer.focus();
}
