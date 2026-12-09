import type { DerivWS, TicksHistoryResponse } from '@deriv/core';
import { getStoredTicks, putStoredTicks } from '@/lib/tick-store';

/**
 * Tick history for the Backtest page (manual test and Auto scan).
 *
 * Deriv only serves the last 24 hours of ticks. loadHistory() downloads
 * what's new since the last save, merges it into the copy saved in this
 * browser (lib/tick-store.ts), and returns the requested number of hours,
 * so history beyond 24 hours builds up as long as a scan runs at least once
 * a day. Gaps (when nothing was downloaded for over 24 hours) stay in the
 * data; the backtest and scan never count a streak across one.
 *
 * Deriv API notes:
 * - Deriv sends at most 5,000 ticks per request, so fetchTickHistory pages
 *   backwards in time.
 * - `end` must be a string ('latest' or an epoch like '1765300000').
 * - A Deriv error comes back as a normal reply with an `error` field (the
 *   socket doesn't reject), so it is checked and thrown here.
 */

const PAGE_SIZE = 5000;
/** More than 24 hours of 1-second ticks, so a fresh download is never cut short by count. */
const MAX_FRESH_TICKS = 90_000;
/** Saved history is trimmed to this many hours per market. */
export const MAX_SAVED_HOURS = 24 * 7;

export interface TickHistory {
  prices: number[];
  times: number[];
}

interface HistoryReply extends Partial<TicksHistoryResponse> {
  error?: { code?: string; message?: string };
}

export async function fetchTickHistory(
  ws: DerivWS,
  symbol: string,
  count: number,
  opts: {
    shouldStop?: () => boolean;
    onProgress?: (got: number, want: number) => void;
    /** Only keep ticks newer than this epoch, and stop paging once it's reached. */
    stopAt?: number;
  } = {}
): Promise<TickHistory | null> {
  const stopAt = opts.stopAt ?? 0;
  const pages: TickHistory[] = [];
  let got = 0;
  let end = 'latest';
  let oldestSoFar = Infinity;
  const maxPages = Math.ceil(count / 500) + 5;
  opts.onProgress?.(0, count);

  for (let page = 0; got < count && page < maxPages; page++) {
    if (opts.shouldStop?.()) return null;
    const res = await ws.send<HistoryReply>({
      ticks_history: symbol,
      end,
      count: Math.min(PAGE_SIZE, count - got),
      style: 'ticks',
    });
    if (res.error) {
      // Keep what we already have if a later page fails; fail outright on the first.
      if (pages.length > 0) break;
      throw new Error(res.error.message || res.error.code || 'Deriv returned an error');
    }
    const rawPrices = res.history?.prices ?? [];
    const rawTimes = res.history?.times ?? [];
    // Keep only ticks older than anything already downloaded (no overlaps)
    // and newer than stopAt.
    const prices: number[] = [];
    const times: number[] = [];
    for (let i = 0; i < rawPrices.length; i++) {
      if (rawTimes[i] < oldestSoFar && rawTimes[i] > stopAt) {
        prices.push(rawPrices[i]);
        times.push(rawTimes[i]);
      }
    }
    if (prices.length > 0) {
      pages.push({ prices, times });
      got += prices.length;
      opts.onProgress?.(Math.min(got, count), count);
    }
    const pageOldest = rawTimes.length ? rawTimes[0] : Infinity;
    // Stop when this page added nothing older, or reached what's already saved.
    if (prices.length === 0 || pageOldest <= stopAt) break;
    oldestSoFar = times[0];
    end = String(oldestSoFar - 1);
  }

  const prices: number[] = [];
  const times: number[] = [];
  for (let p = pages.length - 1; p >= 0; p--) {
    prices.push(...pages[p].prices);
    times.push(...pages[p].times);
  }
  // A last page can overshoot; keep the newest `count`.
  if (prices.length > count) {
    prices.splice(0, prices.length - count);
    times.splice(0, times.length - count);
  }
  return { prices, times };
}

export interface LoadedHistory extends TickHistory {
  /** Ticks newly downloaded from Deriv this time. */
  fresh: number;
  /** True if the history came partly from this browser's saved copy. */
  usedSaved: boolean;
}

/**
 * Up to `hours` of the most recent ticks for a market: Deriv's latest ticks
 * merged with the saved copy, which is updated as a side effect.
 */
export async function loadHistory(
  ws: DerivWS,
  symbol: string,
  hours: number,
  opts: { shouldStop?: () => boolean; onProgress?: (fresh: number) => void } = {}
): Promise<LoadedHistory | null> {
  const saved = await getStoredTicks(symbol);
  const savedNewest = saved && saved.times.length ? saved.times[saved.times.length - 1] : 0;

  const fresh = await fetchTickHistory(ws, symbol, MAX_FRESH_TICKS, {
    shouldStop: opts.shouldStop,
    onProgress: (got) => opts.onProgress?.(got),
    stopAt: savedNewest,
  });
  if (!fresh) return null;

  let times: number[];
  let prices: number[];
  if (saved && saved.times.length) {
    times = saved.times.concat(fresh.times);
    prices = saved.prices.concat(fresh.prices);
  } else {
    times = fresh.times;
    prices = fresh.prices;
  }

  // Trim saved history to the newest MAX_SAVED_HOURS and save it.
  if (times.length) {
    const keepFrom = times[times.length - 1] - MAX_SAVED_HOURS * 3600;
    let cut = 0;
    while (cut < times.length && times[cut] < keepFrom) cut++;
    if (cut > 0) {
      times = times.slice(cut);
      prices = prices.slice(cut);
    }
    if (fresh.times.length || cut > 0) await putStoredTicks({ symbol, times, prices });
  }

  // Return only the hours asked for.
  if (times.length) {
    const from = times[times.length - 1] - hours * 3600;
    let i = 0;
    while (i < times.length && times[i] < from) i++;
    if (i > 0) {
      times = times.slice(i);
      prices = prices.slice(i);
    }
  }
  const usedSaved = !!saved && saved.times.length > 0 && times.length > 0 && times[0] <= savedNewest;
  return { times, prices, fresh: fresh.times.length, usedSaved };
}
