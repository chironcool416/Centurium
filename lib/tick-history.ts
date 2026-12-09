import type { DerivWS, TicksHistoryResponse } from '@deriv/core';

/**
 * Download up to `count` of the most recent ticks for a market from Deriv's
 * tick history. Deriv sends at most 5,000 per request, so this pages
 * backwards in time and returns the ticks oldest → newest. Used by the
 * Backtest page (manual test and Auto scan).
 */

const PAGE_SIZE = 5000;

export interface TickHistory {
  prices: number[];
  times: number[];
}

export async function fetchTickHistory(
  ws: DerivWS,
  symbol: string,
  count: number,
  opts: { shouldStop?: () => boolean; onProgress?: (got: number, want: number) => void } = {}
): Promise<TickHistory | null> {
  const pages: TickHistory[] = [];
  let got = 0;
  let end: number | 'latest' = 'latest';
  opts.onProgress?.(0, count);

  while (got < count) {
    if (opts.shouldStop?.()) return null;
    const asked = Math.min(PAGE_SIZE, count - got);
    const res: TicksHistoryResponse = await ws.send<TicksHistoryResponse>({
      ticks_history: symbol,
      end,
      count: asked,
      style: 'ticks',
    });
    const prices = res.history?.prices ?? [];
    const times = res.history?.times ?? [];
    if (prices.length === 0) break;
    pages.push({ prices, times });
    got += prices.length;
    opts.onProgress?.(Math.min(got, count), count);
    const oldest = times[0];
    // Fewer ticks than asked means we've reached the start of the history.
    if (!oldest || prices.length < asked) break;
    end = oldest - 1;
  }

  const prices: number[] = [];
  const times: number[] = [];
  for (let p = pages.length - 1; p >= 0; p--) {
    prices.push(...pages[p].prices);
    times.push(...pages[p].times);
  }
  return { prices, times };
}
