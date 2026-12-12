<script>
  import { onMount } from 'svelte';

  /** @type {{ photos: import('../../data/gallery').Photo[] }} */
  let { photos = [] } = $props();

  // 初期値をローカル配列にコピー（Svelte 5警告回避 + 不変性保証）
  const initialImages = [...photos];
  const imageCount = initialImages.length;

  // 2スロット交互方式：表示中の画像のsrcを変更しない
  let slotA = $state.raw(initialImages[0]);
  // 2枚目以降は1枚目が表示されてから読み込む（同時に読むと1枚目の表示が遅れる）
  let slotB = $state.raw();
  let activeSlot = $state('A');
  let transitioning = $state(false);
  let nextIndex = $state(2 % (imageCount || 1));

  let firstImage;

  // object-fit: cover で画面を埋めるため、縦長の画面では高さ側から幅が決まる（写真は主に 3:2）
  const SIZES = 'max(100vw, 150vh)';

  const duration = 10000;
  const transitionDuration = 2000;

  // インジケーター用
  const currentIndex = $derived(
    initialImages.indexOf(activeSlot === 'A' ? slotA : slotB)
  );

  onMount(() => {
    if (imageCount <= 1) return;

    let timerId = null;
    let active = true;

    const preload = (i) => {
      const image = new Image();
      image.sizes = SIZES;
      image.srcset = initialImages[i].srcset;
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
            if (activeSlot === 'A') slotB = initialImages[nextIndex];
            else slotA = initialImages[nextIndex];
            nextIndex = (nextIndex + 1) % imageCount;
            preload(nextIndex);
            next();
          });
        }, transitionDuration);
      }, duration);
    };

    const start = () => {
      if (!active) return;
      slotB = initialImages[1];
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

{#if initialImages.length > 0}
  <div class="slideshow" style="--t:{transitionDuration}ms;--d:{duration}ms;background:center/cover url({initialImages[0].placeholder})">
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
    <div class="dots">
      {#each initialImages as _, i}
        <div class="dot" class:active={i === currentIndex}>
          {#if i === currentIndex && !transitioning}<span></span>{/if}
        </div>
      {/each}
    </div>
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
