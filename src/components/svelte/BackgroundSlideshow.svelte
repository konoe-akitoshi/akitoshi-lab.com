<script>
  import { onMount } from 'svelte';

  /** @type {{ first: import('../../data/gallery').Photo, listUrl: string }} */
  const { first, listUrl } = $props();

  // 1回の表示で流す枚数。最初の1枚は HTML に入り、残りは開くたびに候補から選ぶ
  const SLIDES = 7;
  let images = $state.raw([first]);

  // 2スロット交互方式：表示中の画像のsrcを変更しない
  let slotA = $state.raw(images[0]);
  // 2枚目以降は1枚目が表示されてから読み込む（同時に読むと1枚目の表示が遅れる）
  let slotB = $state.raw();
  let activeSlot = $state('A');
  let transitioning = $state(false);
  let nextIndex = $state(0);

  let firstImage;

  // object-fit: cover で画面を埋めるため、画面の高さ側から幅が決まることがある（写真は主に 3:2）。
  // 縦長の画面は画素密度が高く、そのままだとスマホに 4K 用が届くので半分に見積もる
  const SIZES = '(orientation: portrait) 75vh, max(100vw, 150vh)';

  const duration = 10000;
  const transitionDuration = 2000;

  // インジケーター用
  const currentIndex = $derived(
    images.indexOf(activeSlot === 'A' ? slotA : slotB)
  );

  onMount(() => {
    let timerId = null;
    let active = true;

    const preload = (i) => {
      const image = new Image();
      image.sizes = SIZES;
      image.srcset = images[i].srcset;
    };

    const next = () => {
      if (!active) return;
      timerId = setTimeout(() => {
        if (!active) return;
        transitioning = true;

        timerId = setTimeout(() => {
          if (!active) return;
          activeSlot = activeSlot === 'A' ? 'B' : 'A';
          transitioning = false;

          requestAnimationFrame(() => {
            if (!active) return;
            if (activeSlot === 'A') slotB = images[nextIndex];
            else slotA = images[nextIndex];
            nextIndex = (nextIndex + 1) % images.length;
            preload(nextIndex);
            next();
          });
        }, transitionDuration);
      }, duration);
    };

    const pick = (list, count) => {
      const rest = list.filter((photo) => photo.src !== first.src);
      for (let i = 0; i < Math.min(count, rest.length); i++) {
        const j = i + Math.floor(Math.random() * (rest.length - i));
        [rest[i], rest[j]] = [rest[j], rest[i]];
      }
      return rest.slice(0, count);
    };

    const start = async () => {
      // 一覧が読めなければ、最初の1枚を出したままにする
      const list = await fetch(listUrl).then((r) => (r.ok ? r.json() : [])).catch(() => []);
      if (!active) return;
      images = [first, ...pick(list, SLIDES - 1)];
      if (images.length <= 1) return;
      nextIndex = 2 % images.length;
      slotB = images[1];
      next();
    };
    if (firstImage?.complete) start();
    else {
      firstImage?.addEventListener('load', start, { once: true });
      firstImage?.addEventListener('error', start, { once: true });
    }
    return () => { active = false; clearTimeout(timerId); };
  });
</script>

{#if first}
  <div class="slideshow" style="--t:{transitionDuration}ms;--d:{duration}ms;background:center/cover url({first.placeholder})">
    <img
      bind:this={firstImage}
      src={slotA.src}
      srcset={slotA.srcset}
      sizes={SIZES}
      fetchpriority="high"
      alt=""
      class="slide"
      class:visible={activeSlot === 'A'}
      class:fading={activeSlot === 'B' && transitioning}
      loading="eager"
      decoding="async"
    />
    <img
      src={slotB?.src}
      srcset={slotB?.srcset}
      sizes={SIZES}
      alt=""
      class="slide"
      class:visible={activeSlot === 'B'}
      class:fading={activeSlot === 'A' && transitioning}
      decoding="async"
    />
    {#if images.length > 1}
      <div class="dots">
        {#each images as _, i}
          <div class="dot" class:active={i === currentIndex}>
            {#if i === currentIndex && !transitioning}<span></span>{/if}
          </div>
        {/each}
      </div>
    {/if}
  </div>
{/if}

<style>
  .slideshow { position: fixed; inset: 0; z-index: -1; overflow: hidden; }
  .slide {
    position: absolute; inset: 0; width: 100vw; height: 100vh;
    object-fit: cover; opacity: 0; z-index: 1; pointer-events: none;
  }
  .slide.visible { opacity: 1; z-index: 2; }
  .slide.fading {
    z-index: 3; will-change: opacity;
    animation: fade var(--t) ease-out forwards;
  }
  @keyframes fade { from { opacity: 0 } to { opacity: 1 } }

  .dots {
    position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%);
    display: flex; gap: 12px; z-index: 10; pointer-events: none;
  }
  .dot {
    width: 24px; height: 2px; background: rgba(255,255,255,.18);
    border-radius: 1px; overflow: hidden; position: relative;
  }
  .dot.active { background: rgba(255,255,255,.45); }
  .dot span {
    display: block; height: 100%; background: rgba(255,255,255,.7);
    animation: progress var(--d) linear forwards;
  }
  @keyframes progress { from { width: 0 } to { width: 100% } }
</style>
