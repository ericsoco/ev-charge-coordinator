/**
 * Messages tab: cursor accumulation over the mocked virtua list, the
 * "N new" pill lifecycle (silent append → dismiss at top / on tap),
 * tap-to-expand, infinite-scroll paging, pull-to-refresh, session test
 * rows, and the shared 401 flag. fetch is stubbed per the App.test
 * pattern; virtua is mocked with a render-everything fake (jsdom has no
 * layout to virtualize).
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Messages from '../src/pages/Messages.svelte';
import type { ApiMessage, MessagesResponse } from '../src/lib/api';
import { session } from '../src/lib/apiSession.svelte';

vi.mock('virtua/svelte', async () => ({
  VList: (await import('./helpers/FakeVList.svelte')).default,
}));

const ok = (data: unknown): Response =>
  ({ ok: true, status: 200, json: async () => data }) as unknown as Response;

function row(id: number, tsMs = id * 1000, body = `body ${id}`): ApiMessage {
  return { id, tsMs, type: 'test', title: `title ${id}`, body };
}

function envelope(
  messages: ApiMessage[],
  opts: { hasMore?: boolean; testMessages?: ApiMessage[] } = {}
): MessagesResponse {
  return {
    messages,
    hasMore: opts.hasMore ?? false,
    testMessages: opts.testMessages ?? [],
  };
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.localStorage.clear();
  session.needsToken = false;
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  // jsdom does not implement Element.scrollTo — the pill tap smooth-scrolls.
  if (typeof Element.prototype.scrollTo !== 'function') {
    Element.prototype.scrollTo = (() => {}) as typeof Element.prototype.scrollTo;
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchMock.mockReset();
});

describe('Messages', () => {
  it('loads the newest page, renders rows clamped, and expands on tap', async () => {
    fetchMock.mockResolvedValueOnce(ok(envelope([row(3), row(2, 2000, 'short')], { hasMore: true })));
    render(Messages);
    expect(await screen.findByText('title 3')).toBeDefined();

    const body = screen.getByText('body 3');
    expect(body.className).toContain('clamped');
    const rowButton = body.closest('button')!;
    expect(rowButton.getAttribute('aria-expanded')).toBe('false');

    await fireEvent.click(rowButton);
    expect(screen.getByText('body 3').className).not.toContain('clamped');
    expect(screen.getByText('body 3').closest('button')!.getAttribute('aria-expanded')).toBe(
      'true'
    );
  });

  it('shows the empty copy when there is nothing yet', async () => {
    fetchMock.mockResolvedValueOnce(ok(envelope([])));
    render(Messages);
    expect(await screen.findByText(/No notifications yet/)).toBeDefined();
  });

  it('pages older rows when scrolled near the bottom (before-cursor)', async () => {
    fetchMock
      .mockResolvedValueOnce(ok(envelope([row(3), row(2)], { hasMore: true })))
      .mockResolvedValueOnce(ok(envelope([row(1)], { hasMore: false })));
    const { container } = render(Messages);
    await screen.findByText('title 3');

    const scroller = container.querySelector('.fake-vlist')!;
    // jsdom has no layout (scrollHeight/clientHeight are 0), so the
    // bottom-proximity check passes — dispatch scroll to trigger paging.
    scroller.dispatchEvent(new Event('scroll'));
    await waitFor(() => expect(screen.getByText('title 1')).toBeDefined());
    expect(String(fetchMock.mock.calls[1][0])).toContain('before=2');
    expect(screen.getByText(/No older messages/)).toBeDefined();
  });

  it('keeps the end-of-history marker inside the list flow as the last item', async () => {
    fetchMock.mockResolvedValueOnce(ok(envelope([row(2), row(1)]))); // hasMore: false
    const { container } = render(Messages);
    await screen.findByText('title 2');

    const marker = screen.getByText(/No older messages/);
    const list = container.querySelector('.fake-vlist')!;
    // Inside the scroller — not a floating overlay on the list.
    expect(list.contains(marker)).toBe(true);
    expect(container.querySelector('.list-wrap > .end-of-list')).toBeNull();
    // Below every row, so it only comes into view at the bottom of the list.
    const rowEls = list.querySelectorAll('.row');
    expect(rowEls.length).toBe(2);
    expect(
      rowEls[1]!.compareDocumentPosition(marker) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('shows the paging spinner while an older page is in flight, then the end marker', async () => {
    let resolveOlder!: (response: Response) => void;
    const older = new Promise<Response>((resolve) => {
      resolveOlder = resolve;
    });
    fetchMock
      .mockResolvedValueOnce(ok(envelope([row(3), row(2)], { hasMore: true })))
      .mockImplementationOnce(() => older);
    const { container } = render(Messages);
    await screen.findByText('title 3');
    expect(screen.queryByText(/No older messages/)).toBeNull();

    const scroller = container.querySelector('.fake-vlist')!;
    scroller.dispatchEvent(new Event('scroll'));
    await screen.findByText(/Loading older messages/);

    resolveOlder(ok(envelope([row(1)], { hasMore: false })));
    await waitFor(() => expect(screen.getByText('title 1')).toBeDefined());
    await waitFor(() => expect(screen.queryByText(/Loading older messages/)).toBeNull());
    expect(screen.getByText(/No older messages \(3 total\)/)).toBeDefined();
  });
});

describe('Messages — "N new" pill', () => {
  it('counts arrivals away from the top, dismisses on tap and on manual scroll-up', async () => {
    fetchMock
      .mockResolvedValueOnce(ok(envelope([row(2), row(1)])))
      .mockResolvedValueOnce(ok(envelope([row(4), row(3), row(2), row(1)])))
      .mockResolvedValueOnce(
        ok(envelope([row(6), row(5), row(4), row(3), row(2), row(1)]))
      )
      .mockResolvedValueOnce(
        ok(
          envelope([row(8), row(7), row(6), row(5), row(4), row(3), row(2), row(1)])
        )
      );
    const { container } = render(Messages);
    await screen.findByText('title 2');
    const scroller = container.querySelector('.fake-vlist')!;

    // Arrivals while at the top never raise a pill (they are visible).
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(screen.getByText('title 4')).toBeDefined());
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // Refresh = incremental after-cursor check, not a page-1 reload.
    expect(String(fetchMock.mock.calls[1][0])).toContain('after=');
    expect(screen.queryByText(/new ↑/)).toBeNull();

    // Scroll away from the top; the next arrivals count into the pill.
    scroller.scrollTop = 200;
    scroller.dispatchEvent(new Event('scroll'));
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(screen.getByText(/2 new/)).toBeDefined());

    // Tap the pill → dismissed (rows are already appended above).
    await fireEvent.click(screen.getByText(/2 new/));
    await waitFor(() => expect(screen.queryByText(/new ↑/)).toBeNull());

    // Arrive again away from the top → pill; manual scroll-up dismisses it.
    scroller.scrollTop = 200;
    scroller.dispatchEvent(new Event('scroll'));
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(screen.getByText(/2 new/)).toBeDefined());
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event('scroll'));
    await waitFor(() => expect(screen.queryByText(/new ↑/)).toBeNull());
  });
});

describe('Messages — pill-tap scroll drive (eased animation survives corrections)', () => {
  /** Pill visible after one arrival-while-scrolled cycle. */
  async function pillReady(): Promise<HTMLElement> {
    fetchMock
      .mockResolvedValueOnce(ok(envelope([row(2), row(1)])))
      .mockResolvedValueOnce(ok(envelope([row(4), row(3), row(2), row(1)])));
    const { container } = render(Messages);
    await screen.findByText('title 2');
    const scroller = container.querySelector('.fake-vlist')!;
    scroller.scrollTop = 200;
    scroller.dispatchEvent(new Event('scroll'));
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(screen.getByText(/2 new/)).toBeDefined());
    return container;
  }

  it('re-issues the smooth scroll after a virtua correction stalls it', async () => {
    const container = await pillReady();
    const scrollTo = vi.spyOn(Element.prototype, 'scrollTo');
    await fireEvent.click(screen.getByText(/2 new/));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo.mock.calls[0][0]).toEqual({ top: 0, behavior: 'smooth' });

    // jsdom never animates: park the scroller mid-flight with no further
    // scroll events — exactly the state a cancelling correction leaves.
    const scroller = container.querySelector('.fake-vlist')!;
    scroller.scrollTop = 500;
    await waitFor(() => expect(scrollTo.mock.calls.length).toBeGreaterThan(1), {
      timeout: 2500,
    });
    expect(scrollTo.mock.calls[1][0]).toEqual({ top: 0, behavior: 'smooth' });

    // Landing ends the drive: once scrollTop reads 0, no more re-issues.
    scroller.scrollTop = 0;
    const settled = scrollTo.mock.calls.length;
    await new Promise((r) => setTimeout(r, 350));
    expect(scrollTo.mock.calls.length).toBeLessThanOrEqual(settled + 1);
  });

  it('aborts the drive when the user touches the list', async () => {
    const container = await pillReady();
    const scrollTo = vi.spyOn(Element.prototype, 'scrollTo');
    await fireEvent.click(screen.getByText(/2 new/));
    expect(scrollTo).toHaveBeenCalledTimes(1);

    container.querySelector('.fake-vlist')!.scrollTop = 500;
    await fireEvent.touchStart(container.querySelector('.list-wrap')!, {
      touches: [{ clientY: 100, clientX: 10 }],
    });
    await new Promise((r) => setTimeout(r, 350));
    expect(scrollTo).toHaveBeenCalledTimes(1); // never re-issued
  });
});

describe('Messages — pull-to-refresh', () => {
  it('ignores a short pull, refreshes past the threshold, and carries the swipe-ignore marker', async () => {
    fetchMock
      .mockResolvedValueOnce(ok(envelope([row(2), row(1)])))
      .mockResolvedValueOnce(ok(envelope([row(3), row(2), row(1)])));
    const { container } = render(Messages);
    await screen.findByText('title 2');
    const wrap = container.querySelector('.list-wrap')!;
    expect(wrap.getAttribute('data-evcc-swipe-ignore')).not.toBeNull();

    // Short pull (dy 40 → pullY 20 < 48): indicator shows, release does not refresh.
    await fireEvent.touchStart(wrap, { touches: [{ clientY: 100, clientX: 10 }] });
    await fireEvent.touchMove(wrap, { touches: [{ clientY: 140, clientX: 10 }] });
    expect(container.querySelector('.pull-indicator.visible')).not.toBeNull();
    await fireEvent.touchEnd(wrap, { touches: [] });
    await waitFor(() =>
      expect(container.querySelector('.pull-indicator.visible')).toBeNull()
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Deep pull (dy 200 → pullY 80 ≥ 48): release triggers the refresh.
    await fireEvent.touchStart(wrap, { touches: [{ clientY: 100, clientX: 10 }] });
    await fireEvent.touchMove(wrap, { touches: [{ clientY: 300, clientX: 10 }] });
    await fireEvent.touchEnd(wrap, { touches: [] });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    // The refresh must be an incremental server CHECK (after-cursor), never
    // a re-download of the pages already loaded on the client.
    expect(String(fetchMock.mock.calls[1][0])).toContain('after=');
    await waitFor(() =>
      expect(container.querySelector('.pull-indicator.visible')).toBeNull()
    );
  });

  it('does not start a pull when the list is scrolled down', async () => {
    fetchMock.mockResolvedValueOnce(ok(envelope([row(2), row(1)])));
    const { container } = render(Messages);
    await screen.findByText('title 2');
    const scroller = container.querySelector('.fake-vlist')!;
    scroller.scrollTop = 200;
    scroller.dispatchEvent(new Event('scroll'));

    const wrap = container.querySelector('.list-wrap')!;
    await fireEvent.touchStart(wrap, { touches: [{ clientY: 100, clientX: 10 }] });
    await fireEvent.touchMove(wrap, { touches: [{ clientY: 300, clientX: 10 }] });
    expect(container.querySelector('.pull-indicator.visible')).toBeNull();
  });
});

describe('Messages — trackpad wheel pull-to-refresh', () => {
  it('a two-finger pull at the top triggers the incremental refresh', async () => {
    fetchMock
      .mockResolvedValueOnce(ok(envelope([row(2), row(1)])))
      .mockResolvedValueOnce(ok(envelope([row(3), row(2), row(1)])));
    const { container } = render(Messages);
    await screen.findByText('title 2');
    const wrap = container.querySelector('.list-wrap')!;

    await fireEvent.wheel(wrap, { deltaY: -120, bubbles: true, cancelable: true });
    await waitFor(() =>
      expect(container.querySelector('.pull-indicator.visible')).not.toBeNull()
    );
    // debounced release (150 ms) -> refresh, and it must be incremental
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 2000 });
    expect(String(fetchMock.mock.calls[1][0])).toContain('after=');
    await waitFor(() =>
      expect(container.querySelector('.pull-indicator.visible')).toBeNull()
    );
  });

  it('a shallow pull releases without refreshing, and wheel-down cancels', async () => {
    fetchMock.mockResolvedValueOnce(ok(envelope([row(2), row(1)])));
    const { container } = render(Messages);
    await screen.findByText('title 2');
    const wrap = container.querySelector('.list-wrap')!;

    // dy 40 → pullY 20 < 48: indicator shows, release does NOT refresh.
    await fireEvent.wheel(wrap, { deltaY: -40, bubbles: true, cancelable: true });
    await waitFor(() =>
      expect(container.querySelector('.pull-indicator.visible')).not.toBeNull()
    );
    await waitFor(() =>
      expect(container.querySelector('.pull-indicator.visible')).toBeNull(),
      { timeout: 2000 }
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // A wheel-down mid-pull aborts the gesture without refreshing.
    await fireEvent.wheel(wrap, { deltaY: -200, bubbles: true, cancelable: true });
    await waitFor(() =>
      expect(container.querySelector('.pull-indicator.visible')).not.toBeNull()
    );
    await fireEvent.wheel(wrap, { deltaY: 60, bubbles: true, cancelable: true });
    await waitFor(() =>
      expect(container.querySelector('.pull-indicator.visible')).toBeNull(),
      { timeout: 2000 }
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('only arms the pull for a gesture that STARTS at the top', async () => {
    fetchMock
      .mockResolvedValueOnce(ok(envelope([row(2), row(1)])))
      .mockResolvedValueOnce(ok(envelope([row(2), row(1)])));
    const { container } = render(Messages);
    await screen.findByText('title 2');
    const scroller = container.querySelector('.fake-vlist')!;
    const wrap = container.querySelector('.list-wrap')!;

    // A scroll that BEGINS below the top and arrives at it mid-gesture must
    // stay a plain scroll for its whole duration — no pull, no fetch.
    scroller.scrollTop = 600;
    scroller.dispatchEvent(new Event('scroll')); // atTop = false
    await fireEvent.wheel(wrap, { deltaY: -120, bubbles: true, cancelable: true });
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event('scroll')); // atTop = true mid-gesture
    await fireEvent.wheel(wrap, { deltaY: -120, bubbles: true, cancelable: true });
    await fireEvent.wheel(wrap, { deltaY: -120, bubbles: true, cancelable: true });
    await new Promise((resolve) => setTimeout(resolve, 300)); // past the debounce
    expect(container.querySelector('.pull-indicator.visible')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // A NEW gesture that starts already at the top still pulls.
    await fireEvent.wheel(wrap, { deltaY: -200, bubbles: true, cancelable: true });
    await waitFor(() =>
      expect(container.querySelector('.pull-indicator.visible')).not.toBeNull()
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 2000 });
    expect(String(fetchMock.mock.calls[1][0])).toContain('after=');
  });
});

describe('Messages — session test rows + auth', () => {
  it('merges session mock rows above the durable list (newest first)', async () => {
    const testRow: ApiMessage = {
      id: -1,
      tsMs: 9_500,
      type: 'test',
      title: '[evcc] test',
      body: '🧪 evcc test notification — notifiers are wired · pill',
    };
    fetchMock.mockResolvedValueOnce(
      ok({ messages: [row(1, 1000)], hasMore: false, testMessages: [testRow] })
    );
    const { container } = render(Messages);
    expect(await screen.findByText('[evcc] test')).toBeDefined();
    const list = container.querySelector('.fake-vlist')!.textContent ?? '';
    expect(list.indexOf('[evcc] test')).toBeLessThan(list.indexOf('title 1'));
  });

  it('raises the shared token flag on 401', async () => {
    fetchMock.mockResolvedValueOnce(
      { ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) } as unknown as Response
    );
    render(Messages);
    await waitFor(() => expect(session.needsToken).toBe(true));
  });
});