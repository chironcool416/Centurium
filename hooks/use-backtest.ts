'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { DerivWS } from '@deriv/core';
import { runBacktest, type BacktestResult, type BacktestSettings } from '@/lib/backtest';
import { fetchTickHistory } from '@/lib/tick-history';

/**
 * Backtest page data. Downloads real past ticks for one market from Deriv's
 * tick history (5,000 per request, paging backwards in time), keeps them in
 * memory, and replays a rule over them with runBacktest(). Changing only the
 * rule or staking reuses the ticks already downloaded. Places no trades.
 */

export type BacktestPhase = 'idle' | 'loading' | 'done' | 'error';

interface TickCache {
  key: string;
  prices: number[];
  times: number[];
}

interface Params {
  ws: DerivWS | null;
  isConnected: boolean;
}

export function useBacktest({ ws, isConnected }: Params) {
  const [phase, setPhase] = useState<BacktestPhase>('idle');
  const [loaded, setLoaded] = useState({ got: 0, want: 0 });
  const [result, setResult] = useState<BacktestResult | null>(null);
  const [error, setError] = useState('');
  const cacheRef = useRef<TickCache | null>(null);
  const abortRef = useRef(false);
  const busyRef = useRef(false);

  useEffect(
    () => () => {
      abortRef.current = true;
    },
    []
  );

  const fetchTicks = useCallback(
    async (symbol: string, count: number): Promise<{ prices: number[]; times: number[] } | null> => {
      if (!ws) return null;
      const key = `${symbol}:${count}`;
      if (cacheRef.current?.key === key) return cacheRef.current;

      const history = await fetchTickHistory(ws, symbol, count, {
        shouldStop: () => abortRef.current,
        onProgress: (got, want) => setLoaded({ got, want }),
      });
      if (!history) return null;
      const { prices, times } = history;
      const data = { key, prices, times };
      cacheRef.current = data;
      return data;
    },
    [ws]
  );

  const run = useCallback(
    async (symbol: string, pipSize: number, count: number, settings: BacktestSettings) => {
      if (busyRef.current) return;
      if (!ws || !isConnected) {
        setError('Not connected to Deriv yet. Wait a moment and try again.');
        setPhase('error');
        return;
      }
      busyRef.current = true;
      abortRef.current = false;
      setError('');
      setPhase('loading');
      try {
        const data = await fetchTicks(symbol, count);
        if (!data) {
          setPhase('idle');
          return;
        }
        if (data.prices.length < 2) {
          setError('No tick history came back for this market.');
          setPhase('error');
          return;
        }
        setResult(runBacktest(data.prices, data.times, pipSize, settings));
        setPhase('done');
      } catch (e) {
        setError(e instanceof Error ? `Could not load ticks: ${e.message}` : 'Could not load ticks.');
        setPhase('error');
      } finally {
        busyRef.current = false;
      }
    },
    [ws, isConnected, fetchTicks]
  );

  const stop = useCallback(() => {
    abortRef.current = true;
  }, []);

  return { phase, loaded, result, error, run, stop };
}
