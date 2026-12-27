'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ActiveSymbol, DerivWS } from '@deriv/core';
import { getLastDigit, pipSizeFromPip } from '@/lib/digit-stats';
import { SYMBOL_DISPLAY_NAMES } from '@/lib/active-symbols-display-names';
import { loadHistory } from '@/lib/tick-history';
import { CONTRACT_LABELS, MIN_STAKE, type BacktestContract, type BacktestDirection, type Side, type StakeMode } from '@/lib/backtest';
import { startAlarm, silenceAlarm } from '@/lib/connection-alarm';
import { writeHandoff, type MinervaHandoff } from '@/lib/minerva-handoff';
import {
  runAutoScan,
  betSide,
  MIN_TRAIN_TRADES,
  contractParams,
  describeCombo,
  type AutoScanResult,
  type ComboResult,
  type MarketData,
} from '@/lib/auto-scan';

/**
 * Auto scan and trade (Backtest page). Repeats:
 *   1. Scan every chosen market × contract × streak × direction on real past
 *      ticks with the double check from lib/auto-scan.ts.
 *   2. Nothing passed → don't trade; wait and scan again later.
 *   3. Something passed → watch live ticks on that market and place a 1-tick
 *      trade each time the signal appears ("once per signal"), or after a
 *      signal keep trading the same bet until take profit ("until take
 *      profit"). The session stops at take profit / stop loss; in "once per
 *      signal" mode it rescans after the trades-per-scan limit.
 *   Before every trade, a stake whose loss would take the session past the
 *   stop loss is either refused (session stops) or lowered to fit.
 * Trades only on a demo account (which includes the practice balance) unless
 * real-account trading is switched on. Practice mode (demo only) trades the
 * top-ranked setup even when nothing passes, to watch the flow.
 */

export type AutoPhase = 'idle' | 'scanning' | 'waiting' | 'watching' | 'trading';
export type AutoLogKind = 'info' | 'win' | 'loss' | 'error' | 'pass';

export interface AutoLogEntry {
  id: number;
  time: number;
  kind: AutoLogKind;
  text: string;
}

export interface AutoSettings {
  markets: string[];
  contracts: BacktestContract[];
  streakMin: number;
  streakMax: number;
  directions: BacktestDirection[];
  /** Hours of history to scan (Deriv's last 24 hours plus any saved history). */
  historyHours: number;
  holdout: number;
  rescanMinutes: number;
  payoutPct: number;
  stake: number;
  stakeMode: StakeMode;
  multiplier: number;
  /** Martingale goes back to the base stake after this many losses in a row (0 = never). */
  maxSteps: number;
  takeProfit: number;
  stopLoss: number;
  /** Scan again after this many trades on one combination. */
  tradesBeforeRescan: number;
  /**
   * once: one trade per signal, then wait for the next signal.
   * untilTp: after a signal, keep trading the same bet on the following ticks
   * until take profit (or stop loss) ends the session.
   */
  tradeMode: 'once' | 'untilTp';
  /** When the next stake could take the session past the stop loss: stop, or lower the stake to fit. */
  nearStopLoss: 'stop' | 'shrink';
  /**
   * Practice mode (demo only): when nothing passes the double check, trade
   * the top-ranked setup anyway so the whole flow can be watched. These
   * trades have no proven edge.
   */
  practiceForce: boolean;
  /**
   * Hand off to Minerva: when set (a preset name), every scan hands the top
   * Even/Odd or Over/Under row to Minerva instead of trading here — whether
   * or not it passed. Rise/Fall rows are skipped. Empty = off.
   */
  handoffPreset: string;
  allowReal: boolean;
}

export interface AutoStats {
  trades: number;
  wins: number;
  profit: number;
  nextStake: number;
}

const EMPTY_STATS: AutoStats = { trades: 0, wins: 0, profit: 0, nextStake: 0 };
const MAX_LOG = 80;

/** Decimal places, used only if Deriv's symbol list hasn't loaded yet. */
const FALLBACK_PIP: Record<string, number> = { R_10: 3, R_25: 3, R_50: 4, R_75: 4, R_100: 2 };

interface Params {
  ws: DerivWS | null;
  isConnected: boolean;
  isAuthenticated: boolean;
  accountType: 'demo' | 'real' | null;
  balance: number | null;
  currency: string;
  symbols: ActiveSymbol[];
  /** Called with the handoff once it's written; the page navigates to Minerva. */
  onHandoff?: (h: MinervaHandoff) => void;
}

interface Tick {
  quote: number;
  epoch: number;
  pip_size?: number;
}

const round2 = (x: number) => Math.round(x * 100) / 100;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function useAutoTrader({ ws, isConnected, isAuthenticated, accountType, balance, currency, symbols, onHandoff }: Params) {
  const [running, setRunning] = useState(false);
  const [phase, setPhase] = useState<AutoPhase>('idle');
  const [progress, setProgress] = useState({ index: 0, total: 0, name: '', fresh: 0 });
  const [scan, setScan] = useState<AutoScanResult | null>(null);
  const [scanNo, setScanNo] = useState(0);
  const [chosen, setChosen] = useState<ComboResult | null>(null);
  const [countdown, setCountdown] = useState(0);
  /** Why we're in the 'waiting' phase: nothing passed, or the rescan timer after Minerva. */
  const [waitReason, setWaitReason] = useState<'nothing' | 'timer'>('nothing');
  const [stats, setStats] = useState<AutoStats>(EMPTY_STATS);
  const [log, setLog] = useState<AutoLogEntry[]>([]);
  /** True while practice mode is trading a setup that failed the double check. */
  const [practiceActive, setPracticeActive] = useState(false);

  const runningRef = useRef(false);
  const waiterRef = useRef<((side: Side | null) => void) | null>(null);
  const logId = useRef(0);
  const balanceRef = useRef(balance);
  balanceRef.current = balance;
  const symbolsRef = useRef(symbols);
  symbolsRef.current = symbols;

  const addLog = useCallback((kind: AutoLogKind, text: string) => {
    setLog((prev) => [{ id: ++logId.current, time: Date.now(), kind, text }, ...prev].slice(0, MAX_LOG));
  }, []);

  const stop = useCallback(() => {
    runningRef.current = false;
    waiterRef.current?.(null);
    waiterRef.current = null;
  }, []);

  useEffect(() => {
    if (!isConnected && runningRef.current) {
      addLog('error', 'Connection lost. Auto stopped.');
      startAlarm('Connection lost. Auto stopped.');
      stop();
    }
  }, [isConnected, stop, addLog]);
  useEffect(() => () => stop(), [stop]);

  const marketInfo = useCallback((symbol: string) => {
    const s = symbolsRef.current.find((x) => x.underlying_symbol === symbol);
    return {
      name: s?.underlying_symbol_name || SYMBOL_DISPLAY_NAMES[symbol] || symbol,
      pipSize: s ? pipSizeFromPip(s.pip_size) : FALLBACK_PIP[symbol] ?? 2,
    };
  }, []);

  /** Wait for a contract to settle; resolves with its profit. */
  const awaitResult = useCallback(
    (contractId: number): Promise<number> =>
      new Promise((resolve, reject) => {
        if (!ws) return reject(new Error('Not connected'));
        let unsub: (() => void) | null = null;
        let done = false;
        const timer = setTimeout(() => {
          if (done) return;
          done = true;
          unsub?.();
          reject(new Error('Timed out waiting for the contract to settle'));
        }, 60_000);
        ws.subscribe({ proposal_open_contract: 1, contract_id: contractId }, (data) => {
          const c = data.proposal_open_contract as { is_sold?: number; profit?: number } | undefined;
          if (!c || !c.is_sold || done) return;
          done = true;
          clearTimeout(timer);
          unsub?.();
          resolve(Number(c.profit ?? 0));
        })
          .then((s) => {
            unsub = s.unsubscribe;
            if (done) s.unsubscribe();
          })
          .catch((e) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            reject(e);
          });
      }),
    [ws]
  );

  /** One full scan. Returns null if stopped or nothing could be loaded. */
  const runScan = useCallback(
    async (s: AutoSettings, n: number): Promise<AutoScanResult | null> => {
      if (!ws) return null;
      setPhase('scanning');
      const data: MarketData[] = [];
      for (let i = 0; i < s.markets.length; i++) {
        if (!runningRef.current) return null;
        const symbol = s.markets[i];
        const { name, pipSize } = marketInfo(symbol);
        setProgress({ index: i + 1, total: s.markets.length, name, fresh: 0 });
        try {
          const h = await loadHistory(ws, symbol, s.historyHours, {
            shouldStop: () => !runningRef.current,
            onProgress: (fresh) => setProgress({ index: i + 1, total: s.markets.length, name, fresh }),
          });
          const got = h?.prices.length ?? 0;
          if (!runningRef.current) return null;
          if (got > 100) {
            data.push({ symbol, name, pipSize, prices: h!.prices, times: h!.times });
          } else {
            addLog('error', `${name}: no tick history came back; skipped it this scan.`);
          }
        } catch (e) {
          addLog('error', `Could not load ticks for ${name} (${e instanceof Error ? e.message : 'error'}); skipped it this scan.`);
        }
      }
      if (!runningRef.current) return null;
      if (data.length === 0) {
        addLog('error', 'Could not load any market data.');
        return null;
      }
      const days = (d: MarketData) => (d.times[d.times.length - 1] - d.times[0]) / 86400;
      addLog(
        'info',
        `Scan ${n}: loaded ${data
          .map((d) => `${d.name.replace('Volatility ', 'Vol ').replace(' Index', '')} ${d.prices.length.toLocaleString()} ticks (${days(d).toFixed(1)} days)`)
          .join(', ')}.`
      );
      const shortest = Math.min(...data.map(days));
      if (s.historyHours > 24 && shortest * 24 < s.historyHours * 0.9) {
        addLog(
          'info',
          `Saved history covers ${shortest.toFixed(1)} of ${(s.historyHours / 24).toFixed(0)} days so far. It grows each day Centurium runs a scan.`
        );
      }
      const result = runAutoScan(data, {
        contracts: s.contracts,
        streakMin: s.streakMin,
        streakMax: s.streakMax,
        directions: s.directions,
        holdout: s.holdout,
        payoutPct: s.payoutPct,
      });
      setScan(result);
      setScanNo(n);
      if (result.passed.length === 0) {
        addLog('info', `Scan ${n} done: 0 of ${result.combos} passed the double check.`);
      } else {
        const best = result.passed[0];
        addLog(
          'pass',
          `Scan ${n} done: ${result.passed.length} of ${result.combos} passed. Best: ${best.symbolName}, ${CONTRACT_LABELS[best.contract].name}, ${describeCombo(best)}.`
        );
      }
      return result;
    },
    [ws, marketInfo, addLog]
  );

  /**
   * Trade one combination on live ticks. Returns 'rescan' after the
   * trades-per-scan limit, or 'stop' when the session should end.
   */
  const tradeCombo = useCallback(
    async (combo: ComboResult, s: AutoSettings, session: { profit: number; trades: number; wins: number; stake: number; lossRun: number }): Promise<'rescan' | 'stop'> => {
      if (!ws) return 'stop';
      let runSide: Side | null = null;
      let runLen = 0;
      let prevQuote: number | null = null;
      let pipSize = combo.pipSize;

      const onTick = (data: Record<string, unknown>) => {
        const tick = (data as { tick?: Tick }).tick;
        if (!tick) return;
        if (tick.pip_size) pipSize = tick.pip_size;
        let side: Side | null;
        if (combo.contract === 'risefall') {
          if (prevQuote === null) side = null;
          else {
            const diff = Number((tick.quote - prevQuote).toFixed(pipSize));
            side = diff > 0 ? 'A' : diff < 0 ? 'B' : null;
          }
          prevQuote = tick.quote;
        } else {
          const d = getLastDigit(tick.quote, pipSize);
          side = combo.contract === 'evenodd' ? (d % 2 === 0 ? 'A' : 'B') : d >= 5 ? 'A' : 'B';
        }
        if (side === null) {
          runSide = null;
          runLen = 0;
          return;
        }
        if (side === runSide) runLen++;
        else {
          runSide = side;
          runLen = 1;
        }
        if (runLen === combo.streak && waiterRef.current) {
          const w = waiterRef.current;
          waiterRef.current = null;
          w(side);
        }
      };

      let unsub: (() => void) | null = null;
      try {
        const sub = await ws.subscribe({ ticks: combo.symbol }, onTick);
        unsub = sub.unsubscribe;
      } catch (e) {
        addLog('error', `Could not watch ${combo.symbolName}: ${e instanceof Error ? e.message : 'error'}`);
        return 'rescan';
      }

      setChosen(combo);
      addLog('info', `Watching ${combo.symbolName} for: ${describeCombo(combo)}.`);
      let tradesHere = 0;
      try {
        /**
         * Place one 1-tick trade on `bet` and settle it. Returns 'stop' when
         * the session should end (take profit, stop loss, balance), else 'ok'.
         */
        const placeTrade = async (bet: Side, followUp: boolean): Promise<'ok' | 'stop'> => {
          let stake = round2(Math.max(MIN_STAKE, session.stake));

          // Stop-loss guard: never place a trade whose loss would take the
          // session past the stop loss.
          if (s.stopLoss > 0) {
            const room = round2(s.stopLoss + session.profit);
            if (stake > room) {
              const fitted = Math.floor(room * 100) / 100;
              if (s.nearStopLoss === 'shrink' && fitted >= MIN_STAKE) {
                addLog('info', `Stake lowered from ${stake.toFixed(2)} to ${fitted.toFixed(2)} so a loss can't pass the stop loss.`);
                stake = fitted;
              } else {
                addLog(
                  'loss',
                  `Stopped before the next trade: a ${stake.toFixed(2)} loss would take you past the stop loss (P/L ${session.profit.toFixed(2)}, limit -${s.stopLoss.toFixed(2)}).`
                );
                return 'stop';
              }
            }
          }
          const bal = balanceRef.current;
          if (bal !== null && stake > bal) {
            addLog('error', `Stopped: the next stake (${stake.toFixed(2)}) is more than your balance (${bal.toFixed(2)}).`);
            return 'stop';
          }

          setPhase('trading');
          const params = contractParams(combo.contract, bet);
          const res = await ws.send<{ buy?: { contract_id: number }; error?: { message?: string } }>({
            buy: 1,
            price: stake,
            parameters: {
              amount: stake,
              basis: 'stake',
              contract_type: params.contract_type,
              currency,
              duration: 1,
              duration_unit: 't',
              underlying_symbol: combo.symbol,
              ...(params.barrier ? { barrier: params.barrier } : {}),
            },
          });
          if (!res.buy) throw new Error(res.error?.message ? `Purchase failed: ${res.error.message}` : 'Purchase failed');
          const pnl = round2(await awaitResult(res.buy.contract_id));

          tradesHere++;
          session.trades++;
          session.profit = round2(session.profit + pnl);
          const label = `${CONTRACT_LABELS[combo.contract][bet]}${followUp ? ' (follow-up)' : ''}`;
          if (pnl > 0) {
            session.wins++;
            session.lossRun = 0;
            session.stake = s.stake;
            addLog('win', `${combo.symbolName} ${label}: win +${pnl.toFixed(2)} (stake ${stake.toFixed(2)})`);
          } else {
            session.lossRun++;
            if (s.stakeMode === 'martingale') {
              session.stake = s.maxSteps > 0 && session.lossRun >= s.maxSteps ? s.stake : round2(stake * s.multiplier);
            }
            addLog('loss', `${combo.symbolName} ${label}: loss ${pnl.toFixed(2)} (stake ${stake.toFixed(2)})`);
          }
          setStats({ trades: session.trades, wins: session.wins, profit: session.profit, nextStake: session.stake });

          if (s.takeProfit > 0 && session.profit >= s.takeProfit) {
            addLog('win', `Take-profit reached (+${session.profit.toFixed(2)}). Auto stopped.`);
            return 'stop';
          }
          if (s.stopLoss > 0 && session.profit <= -s.stopLoss) {
            addLog('loss', `Stop-loss reached (${session.profit.toFixed(2)}). Auto stopped.`);
            return 'stop';
          }
          return 'ok';
        };

        while (runningRef.current && tradesHere < s.tradesBeforeRescan) {
          setPhase('watching');
          const side = await new Promise<Side | null>((resolve) => {
            waiterRef.current = resolve;
          });
          if (side === null || !runningRef.current) return 'stop';

          const bet = betSide(combo.direction, side);
          if ((await placeTrade(bet, false)) === 'stop') return 'stop';

          // "Until take profit": keep trading the same bet, one trade after
          // another, until take profit or stop loss ends the session.
          if (s.tradeMode === 'untilTp') {
            while (runningRef.current) {
              if ((await placeTrade(bet, true)) === 'stop') return 'stop';
            }
            return 'stop';
          }
        }
        if (runningRef.current) addLog('info', `${tradesHere} trades on this setup. Scanning again to check it still holds.`);
        return runningRef.current ? 'rescan' : 'stop';
      } catch (e) {
        addLog('error', `Stopped: ${e instanceof Error ? e.message : 'unexpected error'}`);
        return 'stop';
      } finally {
        waiterRef.current = null;
        unsub?.();
        setChosen(null);
      }
    },
    [ws, currency, awaitResult, addLog]
  );

  const start = useCallback(
    /**
     * firstScanAt: when set, wait until then before the first scan (used when
     * coming back from Minerva, so scans keep to the "Rescan every" setting).
     */
    async (s: AutoSettings, opts?: { firstScanAt?: number }) => {
      if (runningRef.current) return;
      if (!ws || !isConnected) return addLog('error', 'Not connected to Deriv yet.');
      if (!isAuthenticated) return addLog('error', 'Log in to trade.');
      if (accountType !== 'demo' && !s.allowReal) {
        return addLog('error', 'This is a real account. Switch to your demo account, or turn on real-account trading first.');
      }
      if (s.markets.length === 0 || s.contracts.length === 0 || s.directions.length === 0) {
        return addLog('error', 'Pick at least one market, contract and direction.');
      }
      if (!(s.stake >= MIN_STAKE)) return addLog('error', `The stake must be at least ${MIN_STAKE}.`);
      if (s.tradeMode === 'untilTp' && !(s.takeProfit > 0)) {
        return addLog('error', '"Until take profit" needs a take profit above 0, or it would never stop.');
      }
      if (s.stopLoss > 0 && s.stake > s.stopLoss) {
        return addLog('error', 'The stake is bigger than the stop loss. Raise the stop loss or lower the stake.');
      }
      if (s.practiceForce && accountType !== 'demo') {
        return addLog('error', 'Practice mode only runs on a demo account. Switch to demo, or turn practice mode off.');
      }
      if (s.handoffPreset && accountType !== 'demo') {
        return addLog('error', 'Hand off to Minerva only runs on a demo account. Switch to demo, or turn it off.');
      }

      silenceAlarm();
      runningRef.current = true;
      setRunning(true);
      setStats({ ...EMPTY_STATS, nextStake: s.stake });
      addLog(
        'info',
        `Auto started on your ${accountType === 'demo' ? 'demo' : 'REAL'} account${s.practiceForce ? ' in practice mode (trades the top-ranked setup even if it fails)' : ''}.`
      );
      const session = { profit: 0, trades: 0, wins: 0, stake: s.stake, lossRun: 0 };

      let n = 0;
      let handedOff = false;
      const firstWait = opts?.firstScanAt ? Math.ceil((opts.firstScanAt - Date.now()) / 1000) : 0;
      if (firstWait > 0) {
        addLog('info', `Next scan in ${Math.floor(firstWait / 60)}:${String(firstWait % 60).padStart(2, '0')} (rescan every ${s.rescanMinutes} min, counted from the last scan).`);
        setWaitReason('timer');
        setPhase('waiting');
        for (let t = firstWait; t > 0 && runningRef.current; t--) {
          setCountdown(t);
          await sleep(1000);
        }
        setCountdown(0);
        setWaitReason('nothing');
      }
      while (runningRef.current) {
        n++;
        const scanStartedAt = Date.now();
        const result = await runScan(s, n);
        if (!runningRef.current) break;
        // Hand off to Minerva: take the top tradable row (Even/Odd or
        // Over/Under — Minerva's Trade 1 can't trade Rise/Fall), passed or not.
        if (result && s.handoffPreset) {
          const pick = result.ranked.find((r) => r.contract === 'evenodd' || r.contract === 'overunder');
          if (pick) {
            const h: MinervaHandoff = {
              id: `${Date.now()}-${n}`,
              createdAt: Date.now(),
              symbol: pick.symbol,
              symbolName: pick.symbolName,
              contract: pick.contract === 'evenodd' ? 'evenodd' : 'overunder',
              preset: s.handoffPreset,
              scanNo: n,
              scanStartedAt,
              trainRate: pick.train.winRate,
              testRate: pick.test.winRate,
            };
            addLog(
              'pass',
              `Scan ${n}: top tradable row is ${pick.symbolName} · ${CONTRACT_LABELS[pick.contract].name} (${(pick.train.winRate * 100).toFixed(1)}% / ${(pick.test.winRate * 100).toFixed(1)}%). Handing off to Minerva (preset ${s.handoffPreset}, Trade 1 · ${h.contract === 'evenodd' ? 'Even/Odd' : 'Digit Over/Under'})…`
            );
            writeHandoff(h);
            handedOff = true;
            runningRef.current = false;
            onHandoff?.(h);
            break;
          }
          addLog('error', `Scan ${n}: no Even/Odd or Over/Under row to hand off. Tick one of those contracts.`);
        }
        if (result && !s.handoffPreset && result.passed.length > 0) {
          const outcome = await tradeCombo(result.passed[0], s, session);
          if (outcome === 'stop') break;
          continue;
        }
        // Practice mode: nothing passed, so trade the best-looking setup anyway
        // (most signals-qualified first), clearly labelled as unproven.
        if (result && !s.handoffPreset && s.practiceForce && result.ranked.length > 0) {
          const pick = result.ranked.find((r) => r.train.trades >= MIN_TRAIN_TRADES) ?? result.ranked[0];
          addLog(
            'error',
            `Practice mode: nothing passed, trading the top-ranked setup anyway (no proven edge): ${pick.symbolName}, ${CONTRACT_LABELS[pick.contract].name}, ${describeCombo(pick)}. Older ticks ${(pick.train.winRate * 100).toFixed(1)}%, re-check ${(pick.test.winRate * 100).toFixed(1)}%.`
          );
          setPracticeActive(true);
          const outcome = await tradeCombo(pick, s, session);
          setPracticeActive(false);
          if (outcome === 'stop') break;
          continue;
        }
        // Nothing passed (or no data): wait, then scan fresh ticks.
        setPhase('waiting');
        const wait = Math.max(1, Math.round(s.rescanMinutes * 60));
        for (let t = wait; t > 0 && runningRef.current; t--) {
          setCountdown(t);
          await sleep(1000);
        }
        setCountdown(0);
      }

      runningRef.current = false;
      waiterRef.current = null;
      setRunning(false);
      setPracticeActive(false);
      setPhase('idle');
      setCountdown(0);
      setWaitReason('nothing');
      addLog('info', handedOff ? 'Opening Minerva…' : 'Auto stopped.');
    },
    [ws, isConnected, isAuthenticated, accountType, runScan, tradeCombo, addLog, onHandoff]
  );

  return { running, phase, waitReason, progress, scan, scanNo, chosen, countdown, stats, log, practiceActive, start, stop };
}
