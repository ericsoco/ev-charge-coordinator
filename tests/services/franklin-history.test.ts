/**
 * Franklin cloud-history seam: deviceTimeArray parsing, the parallel-array
 * month mapping (null-day drop), and getDailyEnergyHistory's range shape —
 * month chunking with Franklin's month-start startDate quirk staying inside
 * the adapter, requested-range filtering, auth gate. Axios swapped for a
 * recorder; no Python spawned.
 */
import { describe, expect, it } from 'vitest';
import {
  FranklinWHService,
  mapHistoryMonth,
  parseHistoryDay,
} from '../../src/services/FranklinWHService.js';

function localMidnight(year: number, month: number, day: number): number {
  return new Date(year, month - 1, day).getTime();
}

describe('parseHistoryDay', () => {
  it('reads YYYY-MM-DD as local midnight', () => {
    expect(parseHistoryDay('2026-03-05')).toBe(localMidnight(2026, 3, 5));
  });

  it('accepts epoch seconds/millis and full ISO strings defensively', () => {
    const ms = localMidnight(2026, 1, 2);
    expect(parseHistoryDay(ms)).toBe(ms);
    expect(parseHistoryDay(ms / 1000)).toBe(ms);
    expect(parseHistoryDay('2026-01-02T00:00:00Z')).not.toBeNull();
  });

  it('returns null for unusable entries', () => {
    expect(parseHistoryDay(null)).toBeNull();
    expect(parseHistoryDay(undefined)).toBeNull();
    expect(parseHistoryDay('not-a-date')).toBeNull();
    expect(parseHistoryDay(Number.NaN)).toBeNull();
  });
});

describe('mapHistoryMonth', () => {
  // Key names are the REAL wire shape (verified live 2027-01-01): every
  // metric column carries an `Array` suffix — the 2026-11-06 spike log's
  // suffix-less names silently emptied the backfill once.
  it('maps the six parallel arrays onto DailyEnergyRow fields', () => {
    const rows = mapHistoryMonth({
      deviceTimeArray: ['2026-01-01', '2026-01-02'],
      kwhSuArray: [1.5, 2.5],
      kwhUtiInArray: [3.5, 4.5],
      kwhUtiOutArray: [5.5, 6.5],
      kwhFhpChgArray: [7.5, 8.5],
      kwhFhpDiArray: [9.5, 10.5],
      kwhLoadArray: [11.5, 12.5],
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      dayStartTsMs: localMidnight(2026, 1, 1),
      solar: 1.5,
      gridImport: 3.5,
      gridExport: 5.5,
      batteryCharge: 7.5,
      batteryDischarge: 9.5,
      homeLoad: 11.5,
    });
    expect(rows[1].homeLoad).toBe(12.5);
  });

  it('drops null-array days (the vendor empty-history signature)', () => {
    const rows = mapHistoryMonth({
      deviceTimeArray: ['2026-01-01', '2026-01-02', '2026-01-03'],
      kwhSuArray: [1, null, null],
      kwhUtiInArray: [2, null, null],
      kwhUtiOutArray: [3, null, null],
      kwhFhpChgArray: [4, null, null],
      kwhFhpDiArray: [5, null, null],
      kwhLoadArray: [6, null, null],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].solar).toBe(1);
  });

  it('treats partially-null days as 0 on the missing metrics', () => {
    const rows = mapHistoryMonth({
      deviceTimeArray: ['2026-01-01'],
      kwhSuArray: [2],
      kwhUtiInArray: [null],
      kwhUtiOutArray: [3],
      kwhFhpChgArray: [null],
      kwhFhpDiArray: [4],
      kwhLoadArray: [null],
    });
    expect(rows).toEqual([
      {
        dayStartTsMs: localMidnight(2026, 1, 1),
        solar: 2,
        gridImport: 0,
        gridExport: 3,
        batteryCharge: 0,
        batteryDischarge: 4,
        homeLoad: 0,
      },
    ]);
  });

  it('returns [] for null payloads and non-array day columns', () => {
    expect(mapHistoryMonth(null)).toEqual([]);
    expect(mapHistoryMonth(undefined)).toEqual([]);
    expect(mapHistoryMonth({})).toEqual([]);
    expect(mapHistoryMonth({ deviceTimeArray: 'nope' })).toEqual([]);
    expect(mapHistoryMonth({ deviceTimeArray: [] })).toEqual([]);
  });

  it('throws on a shape mismatch instead of silently yielding zero rows', () => {
    // The exact failure that hid the wrong-wire-name bug: days present, but
    // none of the six metric arrays under their expected (Array-suffixed)
    // names — including a payload that uses the old suffix-less spellings.
    expect(() => mapHistoryMonth({ deviceTimeArray: ['2026-01-01'] })).toThrow(
      /none of the six metric arrays/
    );
    expect(() =>
      mapHistoryMonth({
        deviceTimeArray: ['2026-01-01'],
        kwhSu: [1],
        kwhLoad: [2],
      } as unknown as Parameters<typeof mapHistoryMonth>[0])
    ).toThrow(/kwhSu/);
  });
});

describe('getDailyEnergyHistory', () => {
  /** Recorder client: url → payload, plus every GET seen. */
  function withFakeClient(
    service: FranklinWHService,
    handler: (url: string) => unknown,
    authenticated = true
  ): string[] {
    const calls: string[] = [];
    const client = {
      get: async (url: string) => {
        calls.push(url);
        return { data: handler(url) };
      },
      post: async () => ({ data: {} }),
    };
    const internals = service as unknown as Record<string, unknown>;
    internals.client = client;
    internals.authenticated = authenticated;
    return calls;
  }

  function monthPayload(year: number, month: number, days: number) {
    return {
      deviceTimeArray: Array.from(
        { length: days },
        (_unused, index) =>
          `${year}-${String(month).padStart(2, '0')}-${String(index + 1).padStart(2, '0')}`
      ),
      kwhSuArray: Array.from({ length: days }, (_unused, index) => index + 1),
      kwhUtiInArray: Array.from({ length: days }, () => 10),
      kwhUtiOutArray: Array.from({ length: days }, () => 20),
      kwhFhpChgArray: Array.from({ length: days }, () => 30),
      kwhFhpDiArray: Array.from({ length: days }, () => 40),
      kwhLoadArray: Array.from({ length: days }, () => 50),
    };
  }

  it('month-chunks the range, always sending Franklin a month-start startDate', async () => {
    const service = new FranklinWHService();
    const calls = withFakeClient(service, (url) => {
      const startDate = new URL(url, 'http://x').searchParams.get('startDate')!;
      const [year, month] = startDate.split('-').map(Number);
      return monthPayload(year, month, 31);
    });

    const rows = await service.getDailyEnergyHistory('2025-12-15', '2026-02-10');
    expect(calls).toEqual([
      '/history/electric?startDate=2025-12-01',
      '/history/electric?startDate=2026-01-01',
      '/history/electric?startDate=2026-02-01',
    ]);
    // Range-filtered: first day 2025-12-15, last day 2026-02-10 (inclusive).
    expect(rows[0].dayStartTsMs).toBe(localMidnight(2025, 12, 15));
    expect(rows[rows.length - 1].dayStartTsMs).toBe(localMidnight(2026, 2, 10));
    expect(rows).toHaveLength(17 + 31 + 10);
  });

  it('returns [] for an inverted range without calling the proxy', async () => {
    const service = new FranklinWHService();
    const calls = withFakeClient(service, () => monthPayload(2026, 1, 31));
    expect(await service.getDailyEnergyHistory('2026-02-01', '2026-01-01')).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('refuses malformed dates and an unauthenticated service', async () => {
    const service = new FranklinWHService();
    withFakeClient(service, () => monthPayload(2026, 1, 31), true);
    await expect(service.getDailyEnergyHistory('nope', '2026-01-31')).rejects.toThrow(
      /YYYY-MM-DD/
    );
    const unauthenticated = new FranklinWHService();
    withFakeClient(unauthenticated, () => monthPayload(2026, 1, 31), false);
    await expect(
      unauthenticated.getDailyEnergyHistory('2026-01-01', '2026-01-31')
    ).rejects.toThrow(/Not authenticated/);
  });
});
