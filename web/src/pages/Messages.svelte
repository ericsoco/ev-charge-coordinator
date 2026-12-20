<!-- Messages: cursor-paginated notification history over virtua — infinite
     scroll toward older rows, silent top-merges with a floating "N new"
     pill, hand-rolled pull-to-refresh, and session test rows served beside
     the durable pages. 401s flow through the shared session flag. -->
<script lang="ts">
  import { onMount } from 'svelte';
  import { Card } from 'noph-ui';
  import { VList } from 'virtua/svelte';
  import type { ApiMessage, MessagesResponse } from '../lib/api';
  import { AuthError, fetchMessages } from '../lib/api';
  import { createApiLoader, session } from '../lib/apiSession.svelte';
  import LoaderSpinner from '../lib/LoaderSpinner.svelte';
  import {
    browserPlatform,
    detectPushEnv,
    disablePush,
    enablePush,
    pushEnabled,
    pushSupport,
    type EnableResult,
    type PushSupport,
  } from '../lib/push';
  import { countNew, mergeDurable, mergeRows, oldestId, newestId } from './messagesList';
  import { MESSAGES_EMPTY, formatMessageTime } from './messagesText';

  /** One cursor page per fetch (server default 100). */
  const PAGE = 100;
  /** Cap on the newer-than-cursor catch-up loop (a giant gap pages down). */
  const CATCHUP_CAP = 10;
  /** pullY (px) at which a release triggers a refresh. */
  const PULL_THRESHOLD_PX = 48;
  /** scrollTop within this of 0 counts as "at the top". */
  const TOP_EPSILON_PX = 8;
  /** Prefetch older rows when the bottom is within this many px. */
  const NEAR_BOTTOM_PX = 400;
  const POLL_MS = 30_000;
  /** Pill-tap scroll drive: virtua's instant scrollBy corrections cancel
   * Chrome's smooth animation mid-flight — resume after this stall gap. */
  const SMOOTH_STALL_MS = 200;
  const SMOOTH_MAX_RESTARTS = 8;
  /** Quiet gap after the last wheel event that counts as "released". */
  const WHEEL_RELEASE_MS = 150;

  // Durable accumulator (closure, non-reactive) — rendered as a snapshot on
  // loader.state.data so refreshes re-render through the shared loader.
  let durable: ApiMessage[] = [];
  let testRows: ApiMessage[] = [];
  // $state: both drive the rendered footer (paging spinner / end marker).
  let hasMoreOld = $state(false);
  let atTop = true;
  let loadingOlder = $state(false);

  let pillCount = $state(0);
  let pullY = $state(0);
  let pulling = $state(false);
  let ptrBusy = $state(false);
  // $state so the listener effect re-runs when bind:this lands the wrapper.
  let wrapEl = $state<HTMLDivElement | null>(null);
  let touchStartY = 0;
  /** Active eased pill-tap scroll: re-issued while a correction cancels it. */
  let smoothDrive: { scroller: HTMLElement; restarts: number } | null = null;
  let smoothStallTimer: ReturnType<typeof setTimeout> | null = null;
  const expanded = $state<Record<number, boolean>>({});

  // Push enable card: support is probed on mount; enable runs only from a
  // click (the permission prompt must follow a direct user gesture — the
  // iOS/iPadOS rule).
  let support: PushSupport = $state('unsupported');
  let pushOn = $state(false);
  let enableOutcome = $state<EnableResult | null>(null);
  let pushBusy = $state(false);

  async function onEnablePush(): Promise<void> {
    pushBusy = true;
    enableOutcome = await enablePush(browserPlatform());
    pushOn = enableOutcome === 'enabled';
    pushBusy = false;
  }

  async function onDisablePush(): Promise<void> {
    pushBusy = true;
    const result = await disablePush(browserPlatform());
    if (result === 'disabled') pushOn = false;
    pushBusy = false;
  }

  function snapshot(): MessagesResponse {
    return { messages: [...durable], hasMore: hasMoreOld, testMessages: [...testRows] };
  }

  /**
   * Fetch newer-than-newest rows (or the first page), merged into the
   * accumulator. Arrivals while away from the top count into the pill;
   * arrivals at the top are visible immediately (and clear any pill).
   */
  async function pullNewer(): Promise<void> {
    let incoming: ApiMessage[] = [];
    let nextTest: ApiMessage[] = [];
    if (durable.length === 0) {
      const res = await fetchMessages();
      incoming = res.messages ?? [];
      nextTest = res.testMessages ?? [];
      hasMoreOld = res.hasMore === true;
    } else {
      let cursor = newestId(durable) ?? 0;
      for (let page = 0; page < CATCHUP_CAP; page += 1) {
        const res = await fetchMessages(PAGE, null, cursor);
        const rows = res.messages ?? [];
        incoming = mergeDurable(incoming, rows);
        nextTest = res.testMessages ?? [];
        const next = newestId(incoming);
        if (rows.length === 0 || next === null || next <= cursor) break;
        cursor = next;
        if (res.hasMore !== true) break;
      }
    }
    const prevDurable = durable;
    const prevTest = testRows;
    durable = mergeDurable(durable, incoming);
    testRows = nextTest;
    const fresh = countNew(prevDurable, durable) + countNew(prevTest, testRows);
    if (fresh > 0) {
      pillCount = atTop ? 0 : pillCount + fresh;
    }
  }

  /** Scroller metrics for the near-bottom test (false when no list is up). */
  function nearBottomNow(): boolean {
    const scroller = wrapEl?.querySelector('.viewport > div') as HTMLElement | null;
    if (scroller === null) return false;
    return scroller.scrollHeight - (scroller.scrollTop + scroller.clientHeight) <= NEAR_BOTTOM_PX;
  }

  /** Page toward older rows (the infinite-scroll direction). */
  async function loadOlder(): Promise<void> {
    if (loadingOlder || !hasMoreOld) return;
    const cursor = oldestId(durable);
    if (cursor === null) return;
    loadingOlder = true;
    let continuePaging = false;
    try {
      const res = await fetchMessages(PAGE, cursor, null);
      const before = durable.length;
      durable = mergeDurable(durable, res.messages ?? []);
      hasMoreOld = res.hasMore === true;
      loader.state.data = snapshot();
      // Keep paging while the bottom is still in reach — a fast fling
      // shouldn't need one scroll nudge per page.
      continuePaging = durable.length > before && hasMoreOld && nearBottomNow();
    } catch (cause) {
      if (cause instanceof AuthError) {
        session.needsToken = true;
      } else {
        loader.state.error = cause instanceof Error ? cause.message : String(cause);
      }
    } finally {
      loadingOlder = false;
    }
    if (continuePaging) void loadOlder();
  }

  // Shared load session: initial fetch, 30 s poll, focus refresh, token-save
  // refetch, AuthError → global token gate (apiSession owns all of it).
  const loader = createApiLoader<MessagesResponse>(
    async () => {
      await pullNewer();
      return snapshot();
    },
    { pollMs: POLL_MS }
  );

  const rows = $derived(
    loader.state.data === null
      ? []
      : mergeRows(loader.state.data.messages, loader.state.data.testMessages)
  );

  /**
   * Rendered list: message rows with the end-of-history marker as the LAST
   * item — inside the scroller, so it scrolls with the content and only
   * comes into view at the bottom of the list (virtualized: not even
   * mounted while the top is showing).
   */
  type MessageItem = { kind: 'row'; message: ApiMessage } | { kind: 'end' };

  const items = $derived.by((): MessageItem[] => {
    const list: MessageItem[] = rows.map((message) => ({ kind: 'row', message }));
    if (rows.length > 0 && !hasMoreOld) list.push({ kind: 'end' });
    return list;
  });

  function itemKey(item: MessageItem): string | number {
    return item.kind === 'row' ? item.message.id : 'end';
  }

  function toggle(id: number): void {
    expanded[id] = expanded[id] !== true;
  }

  async function refreshPull(): Promise<void> {
    if (ptrBusy) return;
    ptrBusy = true;
    try {
      await loader.refresh();
    } finally {
      ptrBusy = false;
    }
  }

  /**
   * Pill-tap scroll drive. The animation must stay eased, but virtua
   * issues instant `scrollBy` measurement corrections while it runs, and
   * ANY instant scroll cancels Chrome's smooth animation (captured over
   * CDP: freeze mid-flight + content snap). So: watch for the stall the
   * cancellation leaves behind and re-issue the smooth scroll from the
   * current position until we land at 0. Any user interaction on the
   * list aborts the drive; a restart cap guarantees final alignment.
   */
  function armStallWatch(): void {
    if (smoothStallTimer !== null) clearTimeout(smoothStallTimer);
    smoothStallTimer = setTimeout(resumeSmoothDrive, SMOOTH_STALL_MS);
  }

  function resumeSmoothDrive(): void {
    const drive = smoothDrive;
    if (drive === null) return;
    if (Math.abs(drive.scroller.scrollTop) <= 0.5) {
      abortSmoothDrive();
      return;
    }
    if (drive.restarts >= SMOOTH_MAX_RESTARTS) {
      drive.scroller.scrollTo({ top: 0 }); // guaranteed final alignment
      abortSmoothDrive();
      return;
    }
    smoothDrive = { scroller: drive.scroller, restarts: drive.restarts + 1 };
    drive.scroller.scrollTo({ top: 0, behavior: 'smooth' });
    armStallWatch();
  }

  function abortSmoothDrive(): void {
    smoothDrive = null;
    if (smoothStallTimer !== null) {
      clearTimeout(smoothStallTimer);
      smoothStallTimer = null;
    }
  }

  function onPillTap(): void {
    pillCount = 0;
    abortSmoothDrive();
    const scroller = wrapEl?.querySelector('.viewport > div') as HTMLElement | null;
    if (scroller === null) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scroller.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    if (reduce) return;
    smoothDrive = { scroller, restarts: 0 };
    armStallWatch();
  }

  $effect(() => {
    const el = wrapEl;
    if (el === null) return;
    const onScroll = (event: Event): void => {
      const target = event.target as HTMLElement | null;
      if (target === null) return;
      atTop = target.scrollTop <= TOP_EPSILON_PX;
      if (atTop && pillCount > 0) pillCount = 0;
      // A live eased animation keeps producing scroll events — each one
      // pushes the stall deadline out, so only a real cancellation (events
      // stop) triggers a resume.
      if (smoothDrive !== null) armStallWatch();
      if (target.scrollHeight - (target.scrollTop + target.clientHeight) <= NEAR_BOTTOM_PX) {
        void loadOlder();
      }
    };
    const onStart = (event: TouchEvent): void => {
      abortSmoothDrive(); // any touch on the list takes over from the drive
      if (wheelBurst !== null) clearWheelBurst(); // …as does a touch gesture
      const touch = event.touches[0];
      if (touch === undefined || !atTop || ptrBusy) return;
      touchStartY = touch.clientY;
      pulling = true;
    };
    const onMove = (event: TouchEvent): void => {
      if (!pulling) return;
      const touch = event.touches[0];
      if (touch === undefined) return;
      const dy = touch.clientY - touchStartY;
      if (dy <= 0) {
        pullY = 0;
        return;
      }
      event.preventDefault();
      pullY = Math.min(dy * 0.5, 80);
    };
    const onEnd = (): void => {
      if (!pulling) return;
      pulling = false;
      const shouldRefresh = pullY >= PULL_THRESHOLD_PX;
      pullY = 0;
      if (shouldRefresh) void refreshPull();
    };

    // Trackpad/mouse pull: a wheel gesture toward the top WHILE at the top
    // has nothing else it can do — treat it as pull-to-refresh. (Touch
    // screens fire touch events above; desktops only ever fire wheel.)
    //
    // A wheel "burst" = one continuous gesture (ends after WHEEL_RELEASE_MS
    // of quiet or on an opposite-direction event). The pull is armed by the
    // burst's FIRST event only: a scroll that merely ARRIVES at the top
    // started below it and must never become a pull, while a pull that
    // begins already at the top arms for its whole duration.
    let wheelBurst: { armed: boolean } | null = null;
    let wheelPull = 0;
    let wheelReleaseTimer: ReturnType<typeof setTimeout> | null = null;

    const clearWheelBurst = (): void => {
      if (wheelReleaseTimer !== null) clearTimeout(wheelReleaseTimer);
      wheelReleaseTimer = null;
      wheelBurst = null;
      wheelPull = 0;
      pullY = 0;
    };
    const endWheelBurst = (): void => {
      const shouldRefresh = wheelBurst?.armed === true && pullY >= PULL_THRESHOLD_PX;
      clearWheelBurst();
      if (shouldRefresh) void refreshPull();
    };
    const armWheelBurstTimer = (): void => {
      if (wheelReleaseTimer !== null) clearTimeout(wheelReleaseTimer);
      wheelReleaseTimer = setTimeout(endWheelBurst, WHEEL_RELEASE_MS);
    };
    const onWheel = (event: WheelEvent): void => {
      abortSmoothDrive(); // any wheel input takes over from the scroll drive
      if (ptrBusy || pulling) return;
      if (event.deltaY >= 0) {
        // scrolling away from the top ends an active burst (no refresh)
        if (wheelBurst !== null) clearWheelBurst();
        return;
      }
      if (wheelBurst === null) wheelBurst = { armed: atTop }; // arm ONCE, at start
      if (!wheelBurst.armed) {
        // This gesture began below the top — keep it a plain scroll even
        // after arriving at the top; expire the burst quietly.
        armWheelBurstTimer();
        return;
      }
      event.preventDefault(); // consume only the at-top pull-down
      wheelPull += -event.deltaY;
      pullY = Math.min(wheelPull * 0.5, 80);
      armWheelBurstTimer();
    };

    el.addEventListener('scroll', onScroll, { capture: true, passive: true });
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      abortSmoothDrive();
      clearWheelBurst();
      el.removeEventListener('scroll', onScroll, { capture: true });
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('wheel', onWheel);
    };
  });

  onMount(() => {
    const stopLoader = loader.start();
    support = pushSupport(detectPushEnv());
    if (support === 'supported') {
      void pushEnabled(browserPlatform()).then((value) => (pushOn = value));
    }
    return stopLoader;
  });
</script>

<section class="messages">
  <h1 class="title">Messages</h1>

  {#if support === 'supported'}
    <Card variant="elevated" headline="Push notifications">
      {#if pushOn}
        <p class="hint">On — this device gets a push when charging starts or stops.</p>
        <button type="button" onclick={onDisablePush} disabled={pushBusy}>Turn off</button>
      {:else}
        <p class="hint">
          Get a push when charging starts, stops, or the decision engine acts.
        </p>
        <button type="button" onclick={onEnablePush} disabled={pushBusy}>Enable push</button>
      {/if}
      {#if enableOutcome === 'denied'}
        <p class="warn" role="alert">
          Notifications are blocked — allow them for this site in your browser settings, then
          retry.
        </p>
      {:else if enableOutcome === 'dismissed'}
        <p class="warn" role="alert">
          Permission not granted yet — tap Enable push to try again.
        </p>
      {:else if enableOutcome === 'failed'}
        <p class="warn" role="alert">Couldn't enable push — is the daemon reachable?</p>
      {/if}
    </Card>
  {:else if support === 'needs-install'}
    <p class="hint" role="status">
      On iPhone/iPad, push needs the installed app: tap Share → <strong>Add to Home Screen</strong
      >, then open it from your home screen (iOS 16.4+).
    </p>
  {:else if support === 'insecure'}
    <p class="hint" role="status">
      Push needs a secure (https) connection — open this app over the Tailscale or tunnel URL.
    </p>
  {/if}

  {#if !loader.state.loaded}
    <div class="centered">
      <LoaderSpinner label="Loading messages…" />
    </div>
  {:else if rows.length === 0 && loader.state.error !== null}
    <div class="error-card">
      <p class="warn" role="alert">Can't reach the read API: {loader.state.error}</p>
      <button type="button" onclick={() => void loader.refresh()}>Retry</button>
    </div>
  {:else if rows.length === 0}
    <p class="empty" role="status">{MESSAGES_EMPTY}</p>
  {:else}
    <div
      class="list-wrap"
      class:pulling
      bind:this={wrapEl}
      data-evcc-swipe-ignore
      style:transform={`translateY(${pullY}px)`}
    >
      <div class="pull-indicator" class:visible={pullY > 0 || ptrBusy} aria-hidden="true">
        <LoaderSpinner label="" />
      </div>
      <div class="viewport">
        <VList data={items} getKey={itemKey}>
          {#snippet children(item: MessageItem)}
            {#if item.kind === 'row'}
              {@const row = item.message}
              <button
                type="button"
                class="row"
                class:expanded={expanded[row.id] === true}
                aria-expanded={expanded[row.id] === true}
                onclick={() => toggle(row.id)}
              >
                <time class="time" datetime={new Date(row.tsMs).toISOString()}>
                  {formatMessageTime(row.tsMs)}
                </time>
                <span class="text">
                  <span class="row-title">{row.title}</span>
                  <span class="row-body" class:clamped={expanded[row.id] !== true}>
                    {row.body}
                  </span>
                </span>
              </button>
            {:else}
              <div class="end-of-list" role="status">
                No older messages ({rows.length} total)
              </div>
            {/if}
          {/snippet}
        </VList>
      </div>
      {#if loadingOlder}
        <div class="load-more" role="status">
          <LoaderSpinner label="Loading older messages…" />
        </div>
      {/if}
      {#if pillCount > 0}
        <button type="button" class="pill" onclick={onPillTap}>
          {pillCount} new ↑
        </button>
      {/if}
    </div>
    {#if loader.state.error !== null}
      <p class="warn" role="alert">
        Refresh failed: {loader.state.error} — showing the last list.
      </p>
    {/if}
  {/if}
</section>

<style>
  /* Single-column stack; flex-fills the panel, so the height bounds the list
     (the page itself stays put — required for virtualization +
     pull-to-refresh). The panel's own padding carries the nav clearance, so
     no viewport-unit arithmetic lives here. */
  .messages {
    display: flex;
    flex-direction: column;
    gap: var(--evcc-space-2, 8px);
    width: 100%;
    max-width: 640px;
    margin: 0 auto;
    flex: 1;
    min-height: 0;
  }

  .title {
    margin: 0;
    font-size: 1.4rem;
    font-weight: 600;
  }

  .centered {
    display: flex;
    justify-content: center;
    padding: var(--evcc-space-4, 24px) 0;
  }

  .hint {
    margin: 0 0 var(--evcc-space-2, 8px);
    font-size: 0.9rem;
    opacity: 0.85;
  }

  .empty {
    margin: var(--evcc-space-4, 24px) 0;
    opacity: 0.75;
    font-size: 0.95rem;
    text-align: center;
  }

  .warn {
    margin: 0;
    font-size: 0.9rem;
    color: var(--np-color-error, #b3261e);
  }

  .error-card {
    display: flex;
    flex-direction: column;
    gap: var(--evcc-space-2, 8px);
    align-items: flex-start;
  }

  button {
    font: inherit;
    padding: var(--evcc-space-1, 4px) var(--evcc-space-3, 16px);
    cursor: pointer;
  }

  .list-wrap {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    transition: transform 0.18s ease-out;
  }

  .list-wrap.pulling {
    transition: none; /* follow the finger with no lag */
  }

  .viewport {
    height: 100%;
  }

  /* The VList container is view-created DOM (unscoped). Scroll anchoring
     is OFF: virtua owns scroll stability, and Chrome's anchoring was
     measured mutating this scroller behind our back (scrollTop=1500 →
     1478 → 1464 with no JS writes — the pill-tap "8px overshoot then
     snap"; exact at 1500 with none, verified over CDP). */
  .viewport > :global(div) {
    height: 100%;
    overflow-y: auto;
    overflow-anchor: none;
    -webkit-overflow-scrolling: touch;
  }

  .pull-indicator {
    position: absolute;
    top: -44px;
    left: 50%;
    translate: -50% 0;
    opacity: 0;
    transition: opacity 0.15s ease-out;
    pointer-events: none;
  }

  .pull-indicator.visible {
    opacity: 1;
  }

  .pill {
    position: absolute;
    top: 8px;
    left: 50%;
    translate: -50% 0;
    z-index: 2;
    border: none;
    border-radius: 999px;
    padding: 6px 16px;
    font-size: 0.9rem;
    font-weight: 600;
    color: var(--np-color-on-primary, #fff);
    background: var(--np-color-primary, #4c6ef5);
    box-shadow: 0 2px 6px rgb(0 0 0 / 25%);
  }

  /* Paging spinner: a transient bottom overlay while an older page is in
     flight — it only shows during a fetch, which only triggers near the
     bottom of the list. */
  .load-more {
    position: absolute;
    bottom: 6px;
    left: 50%;
    translate: -50% 0;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 4px 12px;
    border-radius: 999px;
    font-size: 0.85rem;
    white-space: nowrap;
    color: var(--np-color-on-surface-variant, #555);
    background: color-mix(in srgb, var(--np-color-surface, #fff) 90%, transparent);
    box-shadow: 0 1px 4px rgb(0 0 0 / 15%);
    pointer-events: none;
  }

  /* End-of-history marker: the list's LAST item, in flow inside the
     scroller — it scrolls with the content and only comes into view at
     the bottom of the list (virtualized: not mounted while the top shows). */
  .end-of-list {
    padding: 12px 16px 20px;
    text-align: center;
    font-size: 0.85rem;
    color: var(--np-color-on-surface-variant, #555);
  }

  .row {
    display: flex;
    gap: var(--evcc-space-3, 16px);
    align-items: baseline;
    width: 100%;
    margin: 0;
    padding: var(--evcc-space-2, 8px) var(--evcc-space-3, 16px);
    text-align: left;
    font: inherit;
    color: inherit;
    background: none;
    border: none;
    border-bottom: 1px solid
      color-mix(in srgb, var(--np-color-on-surface, #1a1a1a) 12%, transparent);
    cursor: pointer;
  }

  .row:focus-visible {
    outline: 2px solid var(--np-color-primary, #4c6ef5);
    outline-offset: -2px;
  }

  .time {
    flex: 0 0 auto;
    font-size: 0.85rem;
    opacity: 0.7;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }

  .text {
    min-width: 0;
  }

  .row-title {
    display: block;
    font-weight: 600;
    font-size: 1rem;
    /* Fixed line box. Emoji-bearing titles ("[evcc] ⚠️") inflate the
       "normal" line box by ~8px, making rows bimodal (80 vs 88 measured) —
       every mode switch is a virtua measurement correction, and each
       correction's instant scrollBy cancels the pill-tap eased animation.
       A fixed box also stops long titles from wrapping (same variance). */
    height: 1.6em;
    line-height: 1.6em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .row-body {
    display: block;
    margin-top: 2px;
    font-size: 0.95rem;
    opacity: 0.85;
    overflow-wrap: anywhere;
  }

  /* 2-line clamp until tapped open (agreed: clamp + expand). */
  .row-body.clamped {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  @media (prefers-reduced-motion: reduce) {
    .list-wrap {
      transition: none;
    }
    .pull-indicator {
      transition: none;
    }
  }
</style>