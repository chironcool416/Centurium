'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { DerivWS } from '@deriv/core';
import { runBacktest, type BacktestResult, type BacktestSettings } from '@/lib/backtest';
import { loadHistory } from '@/lib/tick-history';

/**
 * Backtest page data. Loads real past ticks for one market (Deriv's last 24
 * hours merged with the history saved in this browser, see
 * lib/tick-history.ts), keeps them in memory, and replays a rule over them
 * with runBacktest(). Changing only the rule or staking reuses the ticks
 * already loaded. Places no trades.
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
  const [loaded, setLoaded] = useState({ fresh: 0 });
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
    async (symbol: string, hours: number): Promise<{ prices: number[]; times: number[] } | null> => {
      if (!ws) return null;
      const key = `${symbol}:${hours}`;
      if (cacheRef.current?.key === key) return cacheRef.current;

      setLoaded({ fresh: 0 });
      const history = await loadHistory(ws, symbol, hours, {
        shouldStop: () => abortRef.current,
        onProgress: (fresh) => setLoaded({ fresh }),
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
    async (symbol: string, pipSize: number, hours: number, settings: BacktestSettings) => {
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
        const data = await fetchTicks(symbol, hours);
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
