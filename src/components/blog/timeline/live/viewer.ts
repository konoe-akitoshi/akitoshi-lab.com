import { clock } from '../itinerary';
import { RESIZED, stacked, type Screen } from '../screen';
import { element, type LivePhoto } from './shared';

/** 押した写真を、地図の枠の中で大きく見せる。スマホでは枠が小さいので、画面いっぱいに開いて見せる */
export function openViewer(box: HTMLElement, screen: Screen, photos: LivePhoto[], first: number, opener: HTMLElement) {
  let current = first;
  // 写真のために開いたのなら、写真と一緒に閉じて記事に戻る
  const borrowed = !screen.isOpen && stacked.matches;
  if (borrowed) screen.open();
  const image = element('img');
  const caption = element('span');
  caption.setAttribute('aria-live', 'polite');
  const link = element('a', { textContent: '本文で見る', onclick: () => screen.isOpen && (viewer.remove(), screen.close()) });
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
    if (borrowed) screen.close();
    else if (opener.isConnected) opener.focus();
  };
  const closer = button('閉じる', '×', close);
  const steps = photos.length > 1 ? [button('前の写真', '‹', () => show(current - 1)), button('次の写真', '›', () => show(current + 1))] : [];
  const viewer = element('div', { className: 'viewer' }, image, element('div', {}, ...steps, caption, link, closer));
  viewer.setAttribute('role', 'group');
  viewer.setAttribute('aria-label', '写真');
  viewer.addEventListener('keydown', (event) => {
    const { key } = event;
    if (key === 'Escape') {
      // 地図まで一緒に閉じない
      event.preventDefault();
      close();
    }
    if (key === 'ArrowLeft') show(current - 1);
    if (key === 'ArrowRight') show(current + 1);
  });
  show(first);
  box.append(viewer);
  // 地図ごと閉じたとき（スマホの「戻る」など）は、写真も片付ける
  box.addEventListener(RESIZED, () => viewer.remove(), { once: true });
  closer.focus();
}
