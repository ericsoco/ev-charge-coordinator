/**
 * Session-lived data caches for the Then page — BSoC, system monitor, and
 * weather history. The page remounts on every tab switch, but fetched data
 * must survive for the whole SPA session (until a full reload): every push
 * MERGES into the cache, so coverage only ever grows and a stale in-flight
 * response can add, never evict.
 *
 * Chunk model: a push punches the fresh window through the older chunks
 * (their payload points inside the window are superseded by the fresh
 * response), keeping chunks disjoint, contiguous, and sorted — the coverage
 * runs `needsRefetch` inspects, and the point arrays a snapshot concats.
 */
import type { SeriesResult, WeatherHour } from '../../../src/api/types';
import type { TimeWindow } from '../pages/bsocChart';

/** One fetched window: coverage extent, resolution, and its payload. */
export interface CacheChunk<P> {
  bounds: TimeWindow;
  bucketMs: number;
  payload: P;
}

/** Keep only the SeriesResult points outside `win` (punch helper). */
export function seriesListOutside(list: SeriesResult[], win: TimeWindow): SeriesResult[] {
  return list.map((s) => ({
    ...s,
    points: s.points.filter(([ts]) => ts < win.from || ts > win.to),
  }));
}

/** Keep only the weather hours outside `win`. */
export function hoursOutside(hours: WeatherHour[], win: TimeWindow): WeatherHour[] {
  return hours.filter((h) => h.tsMs < win.from || h.tsMs > win.to);
}

export interface DataCache<P> {
  /** Insert a fetched window: punches older chunks out of it, then appends. */
  push(fresh: CacheChunk<P>, keepOutside: (payload: P, win: TimeWindow) => P): void;
  /** Chunks sorted by window — the coverage runs for needsRefetch. */
  runs(): CacheChunk<P>[];
  clear(): void;
}

export function createDataCache<P>(): DataCache<P> {
  let chunks: CacheChunk<P>[] = [];
  return {
    push(fresh, keepOutside) {
      const kept: CacheChunk<P>[] = [];
      for (const chunk of chunks) {
        const b = chunk.bounds;
        if (b.to <= fresh.bounds.from || b.from >= fresh.bounds.to) {
          kept.push(chunk); // disjoint — untouched
          continue;
        }
        // The fresh window supersedes the overlap: keep the surviving sides
        // as contiguous pieces (a piece with no points left still holds its
        // coverage claim — the server answered for that window).
        if (b.from < fresh.bounds.from) {
          kept.push({
            ...chunk,
            bounds: { from: b.from, to: fresh.bounds.from },
            payload: keepOutside(chunk.payload, {
              from: fresh.bounds.from,
              to: Number.POSITIVE_INFINITY,
            }),
          });
        }
        if (b.to > fresh.bounds.to) {
          kept.push({
            ...chunk,
            bounds: { from: fresh.bounds.to, to: b.to },
            payload: keepOutside(chunk.payload, {
              from: Number.NEGATIVE_INFINITY,
              to: fresh.bounds.to,
            }),
          });
        }
      }
      kept.push(fresh);
      chunks = kept.sort((a, b) => a.bounds.from - b.bounds.from);
    },
    runs: () => chunks,
    clear: () => {
      chunks = [];
    },
  };
}

/** Min/max extent across chunks (null when empty) — the data's bounds. */
export function extentOf(chunks: readonly CacheChunk<unknown>[]): TimeWindow | null {
  if (chunks.length === 0) return null;
  let from = Number.POSITIVE_INFINITY;
  let to = Number.NEGATIVE_INFINITY;
  for (const chunk of chunks) {
    from = Math.min(from, chunk.bounds.from);
    to = Math.max(to, chunk.bounds.to);
  }
  return { from, to };
}

/**
 * Merge each metric (by name, in first-chunk fetch order) across the
 * chunks: chunks are disjoint and ordered, so the point concat stays
 * sorted. The snapshot's bucketMs is the coarsest run — the safe gap
 * threshold fallback for views with fewer than two in-window points.
 */
export function mergeSeriesChunks(chunks: readonly CacheChunk<SeriesResult[]>[]): SeriesResult[] {
  if (chunks.length === 0) return [];
  const extent = extentOf(chunks)!;
  const bucketMs = Math.max(...chunks.map((chunk) => chunk.bucketMs));
  return chunks[0].payload.map((proto) => {
    const points: SeriesResult['points'] = [];
    for (const chunk of chunks) {
      const part = chunk.payload.find((s) => s.metric === proto.metric);
      if (part !== undefined) {
        for (const point of part.points) points.push(point);
      }
    }
    return { ...proto, from: extent.from, to: extent.to, bucketMs, points };
  });
}

/** Merged weather hours (chunks disjoint + ordered → concat stays sorted). */
export function mergeHoursChunks(chunks: readonly CacheChunk<WeatherHour[]>[]): WeatherHour[] {
  const hours: WeatherHour[] = [];
  for (const chunk of chunks) {
    for (const hour of chunk.payload) hours.push(hour);
  }
  return hours;
}

/** Module-level caches: one per SPA session (cleared only by a page reload). */
export const bsocCache = createDataCache<SeriesResult[]>();
export const sysCache = createDataCache<SeriesResult[]>();
export const weatherCache = createDataCache<WeatherHour[]>();

/** Test hook: wipe every cache so mounts start cold. */
export function resetDataCaches(): void {
  bsocCache.clear();
  sysCache.clear();
  weatherCache.clear();
}
