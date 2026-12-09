import type { DerivWS, TicksHistoryResponse } from '@deriv/core';

/**
 * Download up to `count` of the most recent ticks for a market from Deriv's
 * tick history. Deriv sends at most 5,000 per request, so this pages
 * backwards in time and returns the ticks oldest → newest. Used by the
 * Backtest page (manual test and Auto scan).
 *
 * Notes:
 * - Deriv wants `end` as a string ('latest' or an epoch like '1765300000').
 * - A Deriv error comes back as a normal reply with an `error` field (the
 *   socket doesn't reject), so it is checked and thrown here; otherwise a
 *   rejected page would look like "no more history" and stop the download.
 * - A page can be shorter than asked; that alone isn't the end of the
 *   history. The download only stops when a page adds no older ticks.
 */

const PAGE_SIZE = 5000;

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
  opts: { shouldStop?: () => boolean; onProgress?: (got: number, want: number) => void } = {}
): Promise<TickHistory | null> {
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
    // Keep only ticks older than anything already downloaded (no overlaps).
    const prices: number[] = [];
    const times: number[] = [];
    for (let i = 0; i < rawPrices.length; i++) {
      if (rawTimes[i] < oldestSoFar) {
        prices.push(rawPrices[i]);
        times.push(rawTimes[i]);
      }
    }
    if (prices.length === 0) break;
    pages.push({ prices, times });
    got += prices.length;
    oldestSoFar = times[0];
    opts.onProgress?.(Math.min(got, count), count);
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
