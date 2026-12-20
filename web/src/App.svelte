<script lang="ts">
  import { onMount } from 'svelte';
  import Nav from './components/Nav.svelte';
  import TokenPanel from './components/TokenPanel.svelte';
  import Messages from './pages/Messages.svelte';
  import Now from './pages/Now.svelte';
  import Then from './pages/Then.svelte';
  import { session } from './lib/apiSession.svelte';
  import { DEFAULT_TAB, TABS, type TabId } from './lib/tabs';
  import { adjacentTabId, classifySwipe, SWIPE_IGNORE_ATTR } from './lib/swipe';

  let active = $state<TabId>(DEFAULT_TAB);
  const currentLabel = $derived(TABS.find((tab) => tab.id === active)?.label ?? '');

  let shellEl: HTMLDivElement | null = null;
  /** Start of the one-finger gesture in flight; null = none (or opted out). */
  let swipeStart: { x: number; y: number; t: number } | null = null;

  function onTouchStart(event: TouchEvent): void {
    swipeStart = null;
    if (event.touches.length !== 1) return; // multi-touch is a pinch, not a swipe
    const target = event.target;
    if (!(target instanceof Element)) return;
    // Charts own their gestural interface (pan/pinch/readout); the nav is its
    // own control — gestures starting there never switch tabs.
    if (target.closest(`[${SWIPE_IGNORE_ATTR}]`) !== null) return;
    const touch = event.touches[0];
    if (touch === undefined) return;
    swipeStart = { x: touch.clientX, y: touch.clientY, t: event.timeStamp };
  }

  function onTouchEnd(event: TouchEvent): void {
    const start = swipeStart;
    swipeStart = null;
    if (start === null) return;
    const touch = event.changedTouches[0];
    if (touch === undefined) return;
    const direction = classifySwipe(
      touch.clientX - start.x,
      touch.clientY - start.y,
      event.timeStamp - start.t
    );
    if (direction === null) return;
    active = adjacentTabId(active, direction) ?? active;
  }

  onMount(() => {
    const el = shellEl;
    if (el === null) return;
    // Capture on touchstart so chart libs that stopPropagation cannot hide
    // where the gesture began (the ignore rule is decided at start, and a
    // touch's target is fixed for its whole duration). Passive throughout:
    // never preventDefault, so scrolling and chart gestures stay untouched.
    el.addEventListener('touchstart', onTouchStart, { passive: true, capture: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onTouchStart, { capture: true });
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  });
</script>

<div class="shell" bind:this={shellEl}>
  <Nav {active} onselect={(id) => (active = id)} />
  {#if session.needsToken}
    <div class="token-gate">
      <TokenPanel />
    </div>
  {/if}
  <main class="panel" aria-label={currentLabel}>
    {#if active === 'now'}
      <Now />
    {:else if active === 'then'}
      <Then />
    {:else}
      <Messages />
    {/if}
  </main>
</div>

<style>
  /* A DEFINITE viewport height — not min-height. Every descendant
     percentage resolves only down a definite chain, and virtua's scroller
     carries an inline height: 100% (plus contain: strict): with an
     auto/min-height shell the chain reads indefinite, the Messages viewport
     computes to 0, and the list renders no rows at all. Content taller than
     the viewport (Then) overflows the shell and the document scrolls it. */
  .shell {
    height: 100vh;
    height: 100dvh;
    display: flex;
    flex-direction: column;
  }

  /* Flex column so the panel fills the viewport (or whatever the token gate
     leaves of it) instead of ending at its content, and so a height-bound
     page (Messages) can fill the remaining space without viewport-unit
     arithmetic. */
  .panel {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    padding: var(--evcc-space-3, 16px);
    /* Content clearance above the fixed bottom bar: the bar's own height
       (noph-ui NavigationBar min-height 4rem — it scales with root font size
       just like the bar) + the home-indicator inset + one space-3 gutter, so
       a viewport-filling child ends a uniform 16px above the nav. */
    padding-bottom: calc(4rem + env(safe-area-inset-bottom, 0px) + var(--evcc-space-3, 16px));
  }

  /* Shared auth gate (App-level, any deeplinked page raises it). */
  .token-gate {
    padding: var(--evcc-space-3, 16px);
    padding-bottom: 0;
    max-width: 640px;
    margin: 0 auto;
    width: 100%;
    box-sizing: border-box;
  }

  /* M3 expanded (≥840px), or a landscape viewport too short for a bottom
     bar to be free (≥600px wide in landscape — phones rotate oblong): the
     navigation rail sits on the left instead. Nav.svelte shares this exact
     prelude — the rail and the panel's margin must swap together (pinned by
     web/tests/layout-contracts.test.ts). */
  @media (min-width: 840px), (min-width: 600px) and (orientation: landscape) {
    .panel {
      margin-left: 96px; /* collapsed M3 rail width */
      padding-bottom: var(--evcc-space-3, 16px);
    }
  }
</style>