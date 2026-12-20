/**
 * Real-browser layout contracts for the Messages tab — the regression class
 * jsdom cannot see (percentage heights collapsing through an indefinite flex
 * chain, virtua rendering zero rows). Hermetic: every /api route is mocked,
 * so no daemon, token, or stored data is required.
 */
import { expect, test, type Page, type Route } from '@playwright/test';

/** Minimal valid GET /api/now body (empty daemon → Now's empty state). */
const NOW = { nowMs: Date.now(), vehicle: null, battery: null, session: null };

/** 12 messages — enough rows to overflow every viewport under test. */
const MESSAGES = {
  messages: Array.from({ length: 12 }, (_, i) => ({
    id: i + 1,
    tsMs: Date.now() - i * 60_000,
    type: 'test-event',
    title: `Message ${i + 1}`,
    body: `Body of message ${i + 1} — padding so rows reach their clamped two-line height.`,
  })),
  hasMore: false,
  testMessages: [],
};

/**
 * Answer the two endpoints these tests exercise. Deliberately NOT a
 * catch-all api glob: the obvious "**" + "/api/" + "**" pattern also
 * matches vite's module import of "/src/api/types.ts" (it contains the
 * api segment) and hands the app JSON where it needs JavaScript — the app
 * then never mounts. Unmocked endpoints pass through (harmless: these
 * tests only drive Now + Messages).
 */
async function mockApi(page: Page): Promise<void> {
  const respond =
    (body: unknown) =>
    async (route: Route): Promise<void> => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    };
  await page.route('**/api/now*', respond(NOW));
  await page.route('**/api/messages*', respond(MESSAGES));
}

/** Load the app and switch to Messages; resolve once the list is up. */
async function openMessages(page: Page): Promise<void> {
  await page.goto('/');
  // Before the switch, the nav labels are the only elements reading "Messages".
  await page
    .locator('button:visible, [role="button"]:visible')
    .filter({ hasText: 'Messages' })
    .first()
    .click();
  await expect(page.locator('.list-wrap')).toBeVisible();
  await expect(page.locator('button.row').first()).toBeVisible();
}

/** Assert the scroller is viewport-height and actually holds rendered rows. */
async function expectPopulatedScroller(page: Page): Promise<void> {
  const scroller = await page.locator('.viewport > div').boundingBox();
  expect(scroller, 'virtua scroller missing').not.toBeNull();
  // The regression: height:100% resolved to 0px → zero rows for a full list.
  expect(scroller!.height, 'scroller must have real height').toBeGreaterThan(200);
  expect(await page.locator('button.row').count()).toBeGreaterThan(0);
}

/** The Messages tab bounds its own list — the document must not scroll. */
async function expectNoPageScroll(page: Page): Promise<void> {
  const s = await page.evaluate(() => ({
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
  }));
  expect(s.scrollHeight, 'document must not scroll on Messages').toBeLessThanOrEqual(
    s.innerHeight + 1
  );
}

test('footer-bar mode: rows render in a viewport-height scroller above the nav', async ({
  page,
}) => {
  await mockApi(page);
  await openMessages(page);

  await expectPopulatedScroller(page);
  await expectNoPageScroll(page);

  // The panel fills the viewport down to its bottom edge…
  const panel = await page.locator('main.panel').boundingBox();
  expect(panel!.y + panel!.height).toBeCloseTo(932, 0);

  // …and the list ends a uniform gutter above the fixed bottom bar
  // (bar = 64px + the space-3 gutter the panel reserves).
  const list = await page.locator('.list-wrap').boundingBox();
  const bar = await page.locator('.bar').boundingBox();
  const gap = bar!.y - (list!.y + list!.height);
  expect(gap, 'gap between list bottom and footer bar').toBeGreaterThanOrEqual(12);
  expect(gap, 'gap between list bottom and footer bar').toBeLessThanOrEqual(20);
});

test('side-rail mode: same contract with the rail on the left', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await mockApi(page);
  await openMessages(page);

  await expect(page.locator('.rail')).toBeVisible();
  await expect(page.locator('.bar')).toBeHidden();
  await expectPopulatedScroller(page);
  await expectNoPageScroll(page);

  // Rail gutter: the panel offsets by the collapsed rail width…
  const panel = await page.locator('main.panel').boundingBox();
  expect(panel!.x).toBe(96);

  // …and the list ends a uniform gutter above the viewport bottom.
  const list = await page.locator('.list-wrap').boundingBox();
  const gap = 800 - (list!.y + list!.height);
  expect(gap, 'gap between list bottom and viewport bottom').toBeGreaterThanOrEqual(12);
  expect(gap, 'gap between list bottom and viewport bottom').toBeLessThanOrEqual(20);
});

test('a definite shell height still lets taller content document-scroll', async ({
  page,
}) => {
  // The fix for the 0-height collapse gave .shell a fixed height: 100dvh.
  // The other half of that contract: content exceeding it must scroll the
  // document (this is how the Then tab pages), not clip.
  await mockApi(page);
  await page.goto('/');
  const scrolled = await page.evaluate(() => {
    const panel = document.querySelector('main.panel');
    if (panel === null) return false;
    const filler = document.createElement('div');
    filler.style.height = '3000px';
    panel.appendChild(filler);
    return document.documentElement.scrollHeight > window.innerHeight;
  });
  expect(scrolled, 'tall content must scroll the document').toBe(true);
});