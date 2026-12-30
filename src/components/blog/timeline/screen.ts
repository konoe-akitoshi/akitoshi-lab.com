/** 地図を画面いっぱいに開く。地図そのものを移すので、動く地図を読み込む前でも、読み込んだ後でも使える */
export interface Screen {
  readonly isOpen: boolean;
  /** 下から出した時刻の並びが、いま地図を隠している高さ（px） */
  readonly covered: number;
  /** at を渡すと、並びのその行が見えるように開く */
  open(at?: HTMLElement): void;
  close(): void;
}

/** 開いたときと閉じたときに、地図の箱へ送る合図 */
export const RESIZED = 'screen-resized';
/** 時刻の並びを上げ下げしたときに送る合図。detail は、見える範囲の真ん中が下へ動いた幅（px） */
export const SHIFTED = 'screen-shifted';

/** 時刻の並びが地図の下に来る幅。このときだけ、開いた地図の下から並びを出す */
export const stacked = matchMedia('(width < 40rem)');

export function screenOf(log: HTMLElement, box: HTMLElement): Screen {
  const dialog = log.querySelector<HTMLDialogElement>('dialog')!;
  const toggle = box.querySelector<HTMLButtonElement>('[data-screen]')!;
  const home = box.parentElement!;
  // 上げ下げはブラウザのスクロールに任せる。sheet が送られると panel が上がる
  const sheet = dialog.querySelector<HTMLElement>('.sheet')!;
  const panel = sheet.querySelector<HTMLElement>('.panel')!;
  const list = sheet.querySelector<HTMLElement>('.list')!;
  const grip = sheet.querySelector<HTMLButtonElement>('.grip')!;
  const rows = log.querySelector<HTMLElement>('.itinerary')!;
  const rowsHome = rows.parentElement!;
  let opener: Element | null = null;
  /** 前に合図を送ったときに隠れていた高さ */
  let before = 0;

  const raised = () => sheet.scrollTop > (sheet.scrollHeight - sheet.clientHeight) / 2;
  /** 上げきったとき、または下げきったときに隠れる高さ。動いている途中でも、行き先の値になる */
  const coveredNow = () => (!dialog.open || sheet.hidden ? 0 : panel.offsetHeight - (raised() ? 0 : sheet.scrollHeight - sheet.clientHeight));
  const follow = (height: number) => box.style.setProperty('--covered', `${height}px`);
  const mark = () => {
    sheet.toggleAttribute('data-raised', raised());
    grip.setAttribute('aria-expanded', String(raised()));
  };
  const settle = (label: string) => {
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
    box.dispatchEvent(new Event(RESIZED));
  };

  const screen: Screen = {
    get isOpen() {
      return dialog.open;
    },
    get covered() {
      return coveredNow();
    },
    open(at) {
      if (dialog.open) return;
      opener = document.activeElement;
      const withRows = stacked.matches;
      if (withRows) {
        // 抜いた分の高さを残し、閉じたときに記事の位置が変わらないようにする
        rowsHome.style.height = `${rowsHome.offsetHeight}px`;
        list.append(rows);
      }
      sheet.hidden = !withRows;
      dialog.prepend(box);
      dialog.showModal();
      if (withRows) {
        sheet.scrollTop = sheet.scrollHeight;
        before = coveredNow();
        follow(before);
        mark();
        if (at) list.scrollTop += at.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientHeight / 2;
      }
      settle('地図を閉じる');
    },
    close: () => dialog.close(),
  };

  sheet.addEventListener('scroll', () => {
    if (!dialog.open) return;
    follow(sheet.clientHeight - panel.getBoundingClientRect().top);
    if (raised() === sheet.hasAttribute('data-raised')) return;
    mark();
    const after = coveredNow();
    box.dispatchEvent(new CustomEvent(SHIFTED, { detail: (before - after) / 2 }));
    before = after;
  });
  grip.addEventListener('click', () => sheet.scrollTo({ top: raised() ? 0 : sheet.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));

  // Esc やスマホの「戻る」で閉じたときも、ここを通る
  dialog.addEventListener('close', () => {
    home.append(box);
    rowsHome.append(rows);
    rowsHome.style.height = '';
    follow(0);
    settle('地図を画面いっぱいに開く');
    if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
  });
  toggle.addEventListener('click', () => (dialog.open ? screen.close() : screen.open()));
  return screen;
}
