/**
 * Messages tab push enable card — support-matrix rendering (supported /
 * needs-install / insecure) and the click-only enable flow against a fake
 * platform. `../src/lib/push` is mocked per-file so jsdom's missing
 * Notification/serviceWorker/PushManager never leak into other suites;
 * enable/disable stay the real implementations driven through the fake.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Messages from '../src/pages/Messages.svelte';
import type { MessagesResponse, PushSubscribeRequest } from '../src/lib/api';

vi.mock('virtua/svelte', async () => ({
  VList: (await import('./helpers/FakeVList.svelte')).default,
}));

const pushState = vi.hoisted(() => ({
  env: {
    secure: true,
    hasServiceWorker: true,
    hasPushManager: true,
    hasNotification: true,
    isIos: false,
    standalone: false,
  },
  permission: 'granted' as NotificationPermission,
  subscription: null as PushSubscribeRequest | null,
  postSubscribe: null as PushSubscribeRequest | null,
  postUnsubscribe: null as string | null,
}));

vi.mock('../src/lib/push', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/push')>();
  return {
    ...actual,
    detectPushEnv: () => pushState.env,
    pushEnabled: async () => pushState.subscription !== null,
    browserPlatform: (): import('../src/lib/push').PushPlatform => ({
      registerServiceWorker: vi.fn(async () => undefined),
      requestPermission: vi.fn(async () => pushState.permission),
      getPublicKey: vi.fn(async () => 'pub-key'),
      getSubscription: vi.fn(async () => pushState.subscription),
      subscribe: vi.fn(async () => ({
        endpoint: 'https://push.example/x',
        keys: { p256dh: 'k', auth: 'a' },
      })),
      postSubscribe: vi.fn(async (subscription) => {
        pushState.postSubscribe = subscription;
      }),
      unsubscribe: vi.fn(async () => {
        pushState.subscription = null;
      }),
      postUnsubscribe: vi.fn(async (endpoint) => {
        pushState.postUnsubscribe = endpoint;
      }),
    }),
  };
});

const ok = (data: unknown): Response =>
  ({ ok: true, status: 200, json: async () => data }) as unknown as Response;

const EMPTY: MessagesResponse = { messages: [], hasMore: false, testMessages: [] };

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  window.localStorage.clear();
  fetchMock = vi.fn().mockResolvedValueOnce(ok(EMPTY));
  vi.stubGlobal('fetch', fetchMock);
  pushState.env = {
    secure: true,
    hasServiceWorker: true,
    hasPushManager: true,
    hasNotification: true,
    isIos: false,
    standalone: false,
  };
  pushState.permission = 'granted';
  pushState.subscription = null;
  pushState.postSubscribe = null;
  pushState.postUnsubscribe = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe('Messages push card', () => {
  it('enables from a click — the permission prompt runs inside the gesture', async () => {
    render(Messages);
    const button = await screen.findByRole('button', { name: 'Enable push' });

    await fireEvent.click(button);

    // The whole platform flow ran and the server copy was upserted.
    await waitFor(() => expect(pushState.postSubscribe).not.toBeNull());
    expect(pushState.postSubscribe).toEqual({
      endpoint: 'https://push.example/x',
      keys: { p256dh: 'k', auth: 'a' },
    });
    expect(await screen.findByText(/On — this device gets a push/)).toBeDefined();
    expect(screen.getByRole('button', { name: 'Turn off' })).toBeDefined();
  });

  it('renders the blocked-permission guidance after a denied prompt', async () => {
    pushState.permission = 'denied';
    render(Messages);
    const button = await screen.findByRole('button', { name: 'Enable push' });

    await fireEvent.click(button);

    expect(await screen.findByText(/Notifications are blocked/)).toBeDefined();
    expect(pushState.postSubscribe).toBeNull();
  });

  it('turns off: browser unsubscribe first, then the server row', async () => {
    pushState.subscription = {
      endpoint: 'https://push.example/existing',
      keys: { p256dh: 'k2', auth: 'a2' },
    };
    render(Messages);
    const button = await screen.findByRole('button', { name: 'Turn off' });

    await fireEvent.click(button);

    await waitFor(() => expect(pushState.postUnsubscribe).toBe('https://push.example/existing'));
    expect(await screen.findByRole('button', { name: 'Enable push' })).toBeDefined();
  });

  it('guides iOS browsers to install instead of offering the button', async () => {
    pushState.env = { ...pushState.env, isIos: true, standalone: false };
    render(Messages);

    expect(await screen.findByText(/Add to Home Screen/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Enable push' })).toBeNull();
  });

  it('explains a non-secure origin instead of offering the button', async () => {
    pushState.env = { ...pushState.env, secure: false };
    render(Messages);

    expect(await screen.findByText(/secure \(https\) connection/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Enable push' })).toBeNull();
  });
});