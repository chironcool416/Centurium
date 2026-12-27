'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { DerivWS, Tick } from '@deriv/core';
import { getLastDigit } from '@/lib/digit-stats';
import { emptySeq, stepSequence, type Stage } from '@/lib/differ-sequence';

export interface SeqBotConfig {
  stages: Stage[];
  target: number | null;
  stake: number;
  takeProfit: number; // 0 = off
  stopLoss: number; // 0 = off
  multiplier: number; // 1 = no martingale
  startAfter: number; // losses in a row before multiplying
  maxStake: number;
}

interface Params {
  ws: DerivWS | null;
  isConnected: boolean;
  currentTick: Tick | null;
  pipSize: number;
  symbol: string | undefined;
  currency: string;
  balance: number | null;
}

export interface SeqTrade { id: number; time: string; digit: number; exit: number | null; stake: number; profit: number }

export function useSequenceDifferBot({ ws, isConnected, currentTick, pipSize, symbol, currency, balance }: Params) {
  const [running, setRunning] = useState(false);
  const [trading, setTrading] = useState(false);
  const [seq, setSeq] = useState(emptySeq);
  const [stats, setStats] = useState({ wins: 0, losses: 0, pnl: 0 });
  const [log, setLog] = useState<{ id: number; text: string }[]>([]);
  const [trades, setTrades] = useState<SeqTrade[]>([]);
  const runningRef = useRef(false);
  const busyRef = useRef(false);
  const seqRef = useRef(emptySeq());
  const pnlRef = useRef(0);
  const cfgRef = useRef<SeqBotConfig | null>(null);
  const logId = useRef(0);
  const lossRef = useRef(0);

  const addLog = useCallback((text: string) => {
    const line = `${new Date().toLocaleTimeString()}  ${text}`;
    setLog((l) => [{ id: ++logId.current, text: line }, ...l].slice(0, 50));
  }, []);

  const reset = useCallback(() => {
    seqRef.current = emptySeq();
    setSeq(seqRef.current);
  }, []);

  const stop = useCallback((reason = 'Stopped') => {
    if (!runningRef.current) return;
    runningRef.current = false;
    setRunning(false);
    reset();
    addLog(reason);
  }, [addLog, reset]);

  const start = useCallback((cfg: SeqBotConfig) => {
    cfgRef.current = cfg;
    pnlRef.current = 0;
    lossRef.current = 0;
    setStats({ wins: 0, losses: 0, pnl: 0 });
    setTrades([]);
    runningRef.current = true;
    setRunning(true);
    reset();
    addLog('Started');
  }, [addLog, reset]);

  const trade = useCallback(async (digit: number, market: string) => {
    const cfg = cfgRef.current!;
    if (!ws) return;
    const steps = Math.max(0, lossRef.current - cfg.startAfter);
    const stake = Math.round(cfg.stake * Math.pow(cfg.multiplier, steps) * 100) / 100;
    if (stake > cfg.maxStake) return stop(`Stopped: next stake ${stake.toFixed(2)} is over your maximum`);
    if (cfg.stopLoss > 0 && stake - pnlRef.current > cfg.stopLoss + 0.001)
      return stop(`Stopped: losing the next stake ${stake.toFixed(2)} would pass your stop loss`);
    if (balance !== null && stake > balance) return stop('Stopped: insufficient balance');
    busyRef.current = true;
    setTrading(true);
    try {
      const res = await ws.send<{ buy?: { contract_id: number } }>({
        buy: 1,
        price: stake,
        parameters: {
          amount: stake, basis: 'stake', contract_type: 'DIGITDIFF', currency,
          duration: 1, duration_unit: 't', underlying_symbol: market, barrier: String(digit),
        },
      });
      if (!res.buy) throw new Error('Purchase failed');
      const contractId = res.buy.contract_id;
      addLog(`Bought Differ ${digit} on ${market}, stake ${stake.toFixed(2)}`);
      const { profit, exitSpot } = await new Promise<{ profit: number; exitSpot: number | null }>((resolve, reject) => {
        let unsub: (() => void) | undefined;
        let done = false;
        const timer = setTimeout(() => {
          done = true;
          unsub?.();
          reject(new Error('No settlement received. Check your Deriv statement'));
        }, 60_000);
        ws.subscribe({ proposal_open_contract: 1, contract_id: contractId }, (data) => {
          const c = data.proposal_open_contract as { is_sold?: number; profit?: number; exit_spot?: number | string } | undefined;
          if (done || !c?.is_sold) return;
          done = true;
          clearTimeout(timer);
          unsub?.();
          resolve({ profit: Number(c.profit ?? 0), exitSpot: c.exit_spot != null ? Number(c.exit_spot) : null });
        }).then((s) => {
          unsub = s.unsubscribe;
          if (done) s.unsubscribe();
        }).catch(reject);
      });
      pnlRef.current += profit;
      const exit = exitSpot === null ? null : getLastDigit(exitSpot, pipSize);
      setTrades((t) => [{ id: contractId, time: new Date().toLocaleTimeString(), digit, exit, stake, profit }, ...t].slice(0, 100));
      const won = profit > 0;
      lossRef.current = won ? 0 : lossRef.current + 1;
      setStats((s) => ({ wins: s.wins + (won ? 1 : 0), losses: s.losses + (won ? 0 : 1), pnl: pnlRef.current }));
      addLog(`${won ? 'Won' : 'Lost'} ${profit.toFixed(2)}`);
      if (cfg.takeProfit > 0 && pnlRef.current >= cfg.takeProfit) stop('Stopped: take profit reached');
      else if (cfg.stopLoss > 0 && pnlRef.current <= -cfg.stopLoss) stop('Stopped: stop loss reached');
    } catch (e) {
      stop(`Stopped: ${(e as { message?: string }).message ?? 'trade error'}`);
    } finally {
      busyRef.current = false;
      setTrading(false);
    }
  }, [ws, balance, currency, pipSize, addLog, stop]);

  useEffect(() => {
    const cfg = cfgRef.current;
    if (!runningRef.current || busyRef.current || !cfg || !currentTick || !symbol) return;
    if (currentTick.symbol !== symbol || currentTick.epoch <= seqRef.current.lastEpoch) return;
    const digit = getLastDigit(currentTick.quote, pipSize);
    const { state, fire, expired } = stepSequence(seqRef.current, digit, currentTick.epoch, cfg.stages, cfg.target);
    if (expired) addLog('Time limit passed, starting over');
    if (state.stage > seqRef.current.stage) addLog(`Stage ${state.stage} of ${cfg.stages.length} done on digit ${state.digit}`);
    seqRef.current = state;
    setSeq(state);
    if (fire !== null) void trade(fire, symbol);
  }, [currentTick, symbol, pipSize, trade, addLog]);

  useEffect(() => {
    if (!isConnected) stop('Stopped: connection lost');
  }, [isConnected, stop]);

  useEffect(() => () => { runningRef.current = false; }, []);

  return { running, trading, seq, stats, log, trades, start, stop };
}
