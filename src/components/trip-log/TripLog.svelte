<script lang="ts">
  import '../blog/timeline/paper.css';
  import { onMount } from 'svelte';
  import type { Basis, Leg } from '../../../scripts/trip-log';
  import { distance } from '../../../scripts/trip-log/geo';
  import { focusOf } from '../blog/timeline/focus';
  import { modes, type Mode } from '../blog/timeline/modes';
  import type { openMap } from './map';
  import type { Answer, Ask, Day, RawLeg } from './worker';

  // タイムラインの補正を試す画面。全部の日を地図で見て、日を選ぶと、その日だけを補正する
  let { sample }: { sample: string } = $props();

  /** 一度に補正できる日数 */
  const LIMIT = 7;
  /** 自宅からこれより離れた日（km）を、旅とみなす */
  const AWAY = 80;
  const DAY = 86_400_000;
  // UnoCSS が見つけられるよう、クラス名はここに全部書く
  const icons: Record<Mode, string> = { walk: 'i-mdi:walk', bike: 'i-mdi:bicycle', train: 'i-mdi:train', bus: 'i-mdi:bus', car: 'i-mdi:car', taxi: 'i-mdi:taxi', ship: 'i-mdi:ferry', plane: 'i-mdi:airplane' };

  interface Row {
    raw?: RawLeg;
    leg?: Leg;
    checks?: string[];
  }

  let canvas: HTMLElement;
  let input: HTMLInputElement;
  let map: ReturnType<typeof openMap>;
  let worker: Worker;

  let name = $state<string>();
  let days = $state.raw<Day[]>([]);
  let loading = $state(true);
  let problem = $state('');
  let date = $state('');
  let count = $state(1);
  let opened = $state(false);
  let rows = $state.raw<Row[]>([]);
  let progress = $state<{ done: number; all: number }>();
  let geojson = $state('');
  let after = $state(true);
  let focused = $state<number>();
  let id = 0;
  /** 読み込んでいるファイルの名前。読めたら name にする */
  let coming: string | undefined;
  let gone = false;

  const shift = (day: string, by: number) => new Date(Date.parse(day) + by * DAY).toISOString().slice(0, 10);
  const last = $derived(shift(date || '2000-01-01', count - 1));
  const label = (day: string) => new Date(`${day}T00:00Z`).toLocaleDateString('ja-JP', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });
  const short = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
  const round = (km: number) => `${km < 10 ? Number(km.toFixed(1)) : Math.round(km).toLocaleString()}km`;

  /** 続けて遠くにいた日を、1つの旅にまとめる。新しい順 */
  const trips = $derived.by(() => {
    const found: { start: string; end: string; far?: number }[] = [];
    for (const { date, far } of days) {
      if (far !== undefined && far < AWAY) continue;
      const before = found.at(-1);
      if (before && Date.parse(date) - Date.parse(before.end) <= DAY) Object.assign(before, { end: date, far: far === undefined ? undefined : Math.max(before.far ?? 0, far) });
      else found.push({ start: date, end: date, far });
    }
    return Object.entries(Object.groupBy(found.reverse(), ({ start }) => start.slice(0, 4))).sort(([a], [b]) => Number(b) - Number(a));
  });
  const kinds: [Basis, string][] = [['record', '確か'], ['guess', '推測'], ['unknown', '記録なし']];
  /** 道筋の言い切れない所。unknown は直線の長さなので、あれば距離も言い切らない */
  const vague = ({ parts }: Leg) => {
    const lengths = { record: 0, guess: 0, unknown: 0 };
    for (const { basis, path } of parts) for (let i = 1; i < path.length; i++) lengths[basis] += distance(path[i - 1]!, path[i]!);
    const all = lengths.record + lengths.guess + lengths.unknown || 1;
    const [guess, unknown] = [lengths.guess / all, lengths.unknown / all];
    const notes = [guess > 0.1 && `道筋は${guess > 0.9 ? '' : '一部'}推測`, unknown > 0.1 && (unknown > 0.9 ? '途中の記録がありません' : '記録のない所があります')].filter(Boolean);
    return { notes: notes.join('。'), about: unknown > 0.1 };
  };
  const span = (start: string, end: string) => (Date.parse(end) - Date.parse(start)) / DAY + 1;

  const ask = (message: Ask) => worker.postMessage(message);

  function load(file: Blob, title?: string) {
    loading = true;
    problem = '';
    ask({ type: 'open', file });
    coming = title;
  }

  function select(day: string, length = 1) {
    date = day;
    count = Math.max(1, Math.min(LIMIT, length));
    open();
  }

  /** 選んだ日を、記録のまま見せる */
  function open() {
    id++;
    opened = true;
    progress = undefined;
    problem = '';
    geojson = '';
    after = true;
    focused = undefined;
    rows = days.filter((day) => day.date >= date && day.date <= last).flatMap(({ legs }) => legs).map((raw) => ({ raw }));
    map.showRaw(rows.map(({ raw }) => ({ mode: raw!.mode, raw: raw!.path })));
  }

  function back() {
    id++;
    opened = false;
    progress = undefined;
    problem = '';
    map.showDays(days);
  }

  function correct() {
    problem = '';
    progress = { done: 0, all: rows.length };
    ask({ type: 'correct', id: ++id, from: `${date}T00:00`, to: `${last}T23:59:59` });
  }

  function receive({ data }: MessageEvent<Answer>) {
    if (data.type === 'opened') {
      days = data.days;
      name = coming;
      loading = false;
      opened = false;
      date = days.at(-1)!.date;
      count = 1;
      map.showDays(days);
      return;
    }
    if (data.type === 'error') {
      if (data.id !== undefined && data.id !== id) return;
      loading = false;
      progress = undefined;
      problem = data.message;
      return;
    }
    if (data.id !== id) return;
    if (data.type === 'leg') {
      const { leg, done, all } = data;
      progress = { done, all };
      const found = rows.findIndex(({ raw }) => raw?.start === leg.start);
      const index = found < 0 ? undefined : found;
      rows = index === undefined ? [...rows, { leg }] : rows.with(index, { ...rows[index]!, leg });
      map.place(index, { mode: leg.mode, fixed: leg.parts, from: leg.from, to: leg.to });
      return;
    }
    // 1本につないだ列車の続きは、並びから外す
    rows = rows.filter(({ leg }) => leg).sort((a, b) => Date.parse(a.leg!.start) - Date.parse(b.leg!.start)).map((row, i) => ({ ...row, checks: data.checks[i] }));
    geojson = data.geojson;
    progress = undefined;
    overview();
  }

  /** 飛行機に合わせると道に沿った様子が見えないので、地上の移動に寄せる */
  const overview = () => map.fit(focusOf(rows.map(({ leg, raw }) => (leg ?? raw)!)).map(({ path }) => path));

  function turn(value: boolean) {
    after = value;
    map.turn(value);
  }

  function look(row: Row, i: number) {
    focused = focused === i ? undefined : i;
    if (focused === undefined) overview();
    else map.focus((row.leg ?? row.raw!).path);
  }

  function save() {
    const link = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([geojson], { type: 'application/geo+json' })), download: `trip-log-${date}.geojson` });
    link.click();
    URL.revokeObjectURL(link.href);
  }

  async function showSample() {
    loading = true;
    const response = await fetch(sample).catch(() => undefined);
    if (response?.ok) load(await response.blob());
    else {
      loading = false;
      problem = '見本を読み込めませんでした';
    }
  }

  /** 地図は大きいので、文字を先に見せてから読む */
  async function start() {
    const [{ openMap }, { default: TripWorker }] = await Promise.all([import('./map'), import('./worker?worker')]);
    if (gone) return;
    worker = new TripWorker();
    worker.onmessage = receive;
    worker.onerror = () => {
      loading = false;
      progress = undefined;
      problem = '読み込めませんでした。ファイルが大きすぎるか、ブラウザが古いかもしれません';
    };
    map = openMap(canvas, (day) => select(day));
    showSample();
  }

  onMount(() => {
    start().catch(() => {
      loading = false;
      problem = '読み込めませんでした。ページを開き直してください';
    });
    return () => {
      gone = true;
      worker?.terminate();
      map?.remove();
    };
  });
</script>

<div class="lab">
  <div class="map paper" bind:this={canvas}></div>

  <section class="panel" aria-label="タイムラインの補正">
    {#if !opened}
      <h1>タイムラインの補正</h1>
      <p>Google マップのタイムラインの途切れた記録を、実際の道や線路に沿った旅のログに直します。</p>

      <div class="file">
        <button class="btn-primary justify-center" onclick={() => input.click()} disabled={loading}>
          <span class="i-mdi:file-upload-outline" aria-hidden="true"></span>自分のタイムラインを開く
        </button>
        <input bind:this={input} type="file" accept=".json,application/json" hidden onchange={() => { const file = input.files?.[0]; if (file) load(file, file.name); input.value = ''; }} />
        <p class="small">ファイルはこのブラウザの中だけで読み、どこにも送りません。補正する日は、まわりの地図を取ってくるので、だいたいの場所（約2km 四方）が地図の配信元に伝わります。</p>
        <details class="small">
          <summary>ファイルの書き出し方</summary>
          <p><b>Android</b>　本体の設定 → 位置情報 → 位置情報サービス → タイムライン → タイムライン データをエクスポート</p>
          <p><b>iPhone</b>　Google マップ → 右上のアイコン → 設定 → 個人的なコンテンツ → タイムライン データをエクスポート</p>
        </details>
      </div>

      {#if problem}<p class="problem" role="alert">{problem}</p>{/if}

      {#if loading}
        <p role="status">読み込んでいます…</p>
      {:else if days.length}
        <div class="source">
          <h2>{name ?? '見本：公開している旅行記の旅'}</h2>
          <span class="small">{days.length.toLocaleString()}日分</span>
          {#if name}<button class="text" onclick={showSample}>見本に戻す</button>{/if}
        </div>

        <form onsubmit={(event) => { event.preventDefault(); open(); }}>
          <label>日付 <input type="date" bind:value={date} min={days[0]!.date} max={days.at(-1)!.date} required /></label>
          <label>日数 <select bind:value={count}>{#each { length: LIMIT }, i}<option value={i + 1}>{i + 1}日</option>{/each}</select></label>
          <button class="btn-secondary">見る</button>
        </form>

        {#each trips as [year, list]}
          <h3>{year}年</h3>
          <ul>
            {#each list! as { start, end, far }}
              <li><button class="trip" onclick={() => select(start, span(start, end))}>
                <span class="when">{short(start)}{#if end !== start}–{short(end)}{/if}</span>
                <span class="small">{span(start, end)}日間</span>
                {#if far !== undefined}<span class="small far">{round(far)}先</span>{/if}
              </button></li>
            {/each}
          </ul>
        {:else}
          <p class="small">遠くへ出かけた日は見つかりませんでした。日付から選べます。</p>
        {/each}
      {/if}
    {:else}
      <button class="text back" onclick={back}><span class="i-mdi:chevron-left" aria-hidden="true"></span>ほかの日</button>
      <h1>{label(date)}{#if count > 1}<span class="from">から{count}日間</span>{/if}</h1>

      {#if progress}
        <div class="bar" role="progressbar" aria-label="補正の進み具合" aria-valuemin="0" aria-valuemax={progress.all} aria-valuenow={progress.done}><i style:width="{(progress.done / Math.max(1, progress.all)) * 100}%"></i></div>
        <p class="small" role="status">{progress.done ? `${progress.all}区間のうち${progress.done}区間` : 'まわりの地図を読んでいます…'}</p>
      {:else if geojson && rows.length}
        <div class="turn" role="group" aria-label="地図に出す線">
          <button aria-pressed={!after} onclick={() => turn(false)}>記録のまま</button>
          <button aria-pressed={after} onclick={() => turn(true)}>補正した後</button>
        </div>
        {#if after}
          <ul class="key small">
            {#each kinds as [basis, name]}<li><svg class={basis} width="32" height="8" aria-hidden="true"><path d="M3 4h26" /></svg>{name}</li>{/each}
          </ul>
        {/if}
      {:else if rows.length && !geojson}
        <button class="btn-primary justify-center w-full" onclick={correct}>{problem ? 'もう一度補正する' : `この${count > 1 ? `${count}日間` : '日'}を補正する`}</button>
      {/if}
      {#if problem}<p class="problem" role="alert">{problem}</p>{/if}

      <ol>
        {#each rows as row, i (row.raw?.start ?? row.leg!.start)}
          {@const { start, end, mode, km } = row.leg ?? row.raw!}
          {@const unsure = row.leg && vague(row.leg)}
          {@const changed = row.leg && row.raw && row.leg.mode !== row.raw.mode}
          <li class="leg">
            {#if count > 1 && i > 0 && start.slice(0, 10) !== (rows[i - 1]!.leg ?? rows[i - 1]!.raw)!.start.slice(0, 10)}<h2>{label(start.slice(0, 10))}</h2>{/if}
            <button aria-pressed={focused === i} onclick={() => look(row, i)}>
              <span class="time">{start.slice(11, 16)}<br />{end.slice(11, 16)}</span>
              <span class="icon {icons[mode]}" style:color={modes[mode].color} role="img" aria-label={modes[mode].label}></span>
              <span class="what">
                {#if row.leg}<b>{row.leg.from}</b><b>{row.leg.to}</b>{:else}<span>{modes[mode].label}</span>{/if}
                {#if unsure?.notes}<span class="small">{unsure.notes}</span>{/if}
                {#if changed}<span class="changed"><s>{modes[row.raw!.mode].label}</s> → {modes[mode].label}</span>{/if}
              </span>
              <span class="km">{unsure?.about ? '約' : ''}{round(km)}</span>
            </button>
            {#if row.checks?.length}
              <details class="small"><summary>自信のない所 {row.checks.length}</summary>{#each row.checks as check}<p>{check.replace(/（-?[\d.]+, -?[\d.]+）/g, '')}</p>{/each}</details>
            {/if}
          </li>
        {:else}
          {#if !problem}<li>この日の移動の記録はありません。</li>{/if}
        {/each}
      </ol>
      {#if geojson && rows.length}<button class="text" onclick={save}>GeoJSON で保存</button>{#if name}<p class="small">自宅の位置も、記録のまま入ります。</p>{/if}{/if}
    {/if}
  </section>
</div>

<style>
  .lab {
    --ink: #24333a;
    --line: var(--colors-gray-200);
    --quiet: var(--colors-gray-600);
    display: grid;
    color: var(--ink);
  }

  .map {
    position: sticky;
    top: var(--header-height);
    z-index: 1;
    height: 45svh;
    background: var(--land);
  }

  .panel {
    padding: 1.25rem;
    background: #fff;
  }

  @media (min-width: 48rem) {
    .lab {
      grid-template-columns: minmax(20rem, 26rem) minmax(0, 1fr);
      height: calc(100svh - var(--header-height));
    }

    .map {
      position: relative;
      top: 0;
      order: 1;
      height: 100%;
    }

    .panel {
      overflow-y: auto;
      overscroll-behavior: contain;
      padding: 1.5rem;
    }
  }

  h1,
  h2,
  h3,
  p {
    margin: 0;
  }

  h1 {
    font-size: 1.375rem;
    line-height: 1.4;
  }

  h2 {
    font-size: 1rem;
  }

  h3 {
    margin-top: 1.5rem;
    padding-bottom: 0.25rem;
    border-bottom: 1px solid var(--line);
    font-size: 0.875rem;
  }

  p {
    margin-top: 0.5rem;
    line-height: 1.7;
  }

  .small {
    color: var(--quiet);
    font-size: 0.8125rem;
    line-height: 1.6;
  }

  .from {
    margin-left: 0.25em;
    font-size: 1rem;
  }

  .file {
    margin-top: 1.25rem;
  }

  .file > button {
    width: 100%;
  }

  summary {
    padding-block: 0.375rem;
    cursor: pointer;
  }

  .problem {
    padding: 0.625rem 0.75rem;
    border-radius: var(--radius-md);
    background: #fdecea;
    color: #8c1d13;
    font-size: 0.875rem;
  }

  .source {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.25rem 0.75rem;
    margin-top: 1.75rem;
  }

  .source h2 {
    overflow-wrap: anywhere;
  }

  .text {
    display: inline-flex;
    align-items: center;
    min-height: 2.75rem;
    padding: 0;
    border: 0;
    background: none;
    color: var(--quiet);
    font-size: 0.875rem;
    text-decoration: underline;
    text-underline-offset: 0.2em;
    cursor: pointer;
  }

  .text:hover {
    color: var(--ink);
  }

  .back {
    margin: -0.625rem 0 0 -0.25rem;
    text-decoration: none;
  }

  form {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: 0.75rem;
    margin-top: 0.75rem;
  }

  label {
    display: grid;
    gap: 0.25rem;
    color: var(--quiet);
    font-size: 0.8125rem;
  }

  form input,
  select {
    height: 2.75rem;
    padding-inline: 0.625rem;
    border: 1px solid var(--colors-gray-400);
    border-radius: var(--radius-md);
    background: #fff;
    color: var(--ink);
    font-size: 1rem;
  }

  form button {
    height: 2.75rem;
  }

  ul,
  ol {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  ol {
    margin-top: 1rem;
  }

  .trip,
  .leg > button {
    display: grid;
    align-items: center;
    width: 100%;
    border: 0;
    border-radius: var(--radius-md);
    background: none;
    color: inherit;
    text-align: left;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }

  .trip {
    grid-template-columns: 7rem 4rem 1fr;
    min-height: 2.75rem;
    padding: 0 0.5rem;
  }

  .far {
    text-align: right;
  }

  .when {
    font-weight: 600;
  }

  .leg {
    border-bottom: 1px solid var(--line);
  }

  .leg h2 {
    padding-block: 1rem 0.25rem;
  }

  .leg > button {
    grid-template-columns: 2.75rem 1.5rem minmax(0, 1fr) auto;
    gap: 0.5rem;
    min-height: 3.5rem;
    padding: 0.5rem 0.25rem;
  }

  .leg > button[aria-pressed='true'] {
    background: var(--colors-gray-100);
  }

  @media (hover: hover) {
    .trip:hover,
    .leg > button:hover {
      background: var(--colors-gray-100);
    }
  }

  .time {
    color: var(--quiet);
    font-size: 0.75rem;
    line-height: 1.6;
  }

  .icon {
    font-size: 1.375rem;
  }

  .what {
    display: grid;
    font-size: 0.9375rem;
    line-height: 1.45;
  }

  .what b {
    font-weight: 600;
  }

  .changed {
    margin-top: 0.125rem;
    color: #a3341f;
    font-size: 0.8125rem;
  }

  .km {
    font-size: 0.875rem;
  }

  .leg details {
    margin: -0.25rem 0 0.5rem 3.75rem;
  }

  .leg details p {
    margin: 0 0 0.375rem;
  }

  .bar {
    height: 0.375rem;
    margin-top: 1rem;
    border-radius: 1em;
    background: var(--line);
    overflow: hidden;
  }

  .bar i {
    display: block;
    height: 100%;
    background: var(--colors-primary-DEFAULT, #3b82f6);
    transition: width 300ms;
  }

  .panel :global(.btn-primary.w-full) {
    margin-top: 0.75rem;
  }

  .turn {
    display: grid;
    grid-template-columns: 1fr 1fr;
    margin-top: 0.75rem;
    border: 1px solid var(--colors-gray-400);
    border-radius: var(--radius-md);
    overflow: hidden;
  }

  .turn button {
    height: 2.75rem;
    border: 0;
    background: #fff;
    color: var(--ink);
    font-size: 0.9375rem;
    cursor: pointer;
  }

  .turn button[aria-pressed='true'] {
    background: var(--ink);
    color: #fff;
  }

  /* 地図の線（map.ts）と同じ切れ方にする */
  .key {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1rem;
    margin-top: 0.625rem;
  }

  .key li {
    display: flex;
    align-items: center;
    gap: 0.375rem;
  }

  .key path {
    fill: none;
    stroke: var(--ink);
    stroke-width: 4.5;
    stroke-linecap: round;
  }

  .key .guess path {
    stroke-width: 3;
    stroke-linecap: butt;
    stroke-dasharray: 7.5 4.5;
  }

  .key .unknown path {
    stroke-width: 2.5;
    stroke-dasharray: 0 7.5;
  }

  .panel :is(button, input, select, summary):focus-visible {
    outline: 2px solid #1d4ed8;
    outline-offset: 2px;
  }

  .turn button:focus-visible {
    outline-offset: -4px;
    outline-color: currentColor;
  }

  @media (prefers-reduced-motion: reduce) {
    .bar i {
      transition: none;
    }
  }
</style>
