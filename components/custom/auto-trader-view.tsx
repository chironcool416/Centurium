'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Radar, Play, Square, AlertTriangle, CheckCircle2, ShieldAlert, Hourglass } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { SYMBOL_DISPLAY_NAMES } from '@/lib/active-symbols-display-names';
import { CONTRACT_LABELS, MIN_STAKE, type BacktestContract, type BacktestDirection, type StakeMode } from '@/lib/backtest';
import { countCombos, describeCombo, MIN_TRAIN_TRADES, MIN_TEST_TRADES } from '@/lib/auto-scan';
import { useAutoTrader, type AutoSettings } from '@/hooks/use-auto-trader';
import { clearStoredTicks, storedHours } from '@/lib/tick-store';
import { endLoop, takeResume } from '@/lib/minerva-handoff';
import { ConnectionAlarmBanner } from '@/components/custom/connection-alarm-banner';
import { BacktestPresetBar } from '@/components/custom/backtest-preset-bar';
import type { ActiveSymbol, DerivWS } from '@deriv/core';

const STORAGE_KEY = 'centurium:auto-settings';
const MARKETS = ['R_10', 'R_25', 'R_50', 'R_75', 'R_100'];
const CONTRACTS: BacktestContract[] = ['evenodd', 'overunder', 'risefall'];
const HISTORY_OPTIONS: [number, string][] = [
  [24, 'Last 24 hours'],
  [72, 'Up to 3 days'],
  [168, 'Up to 7 days'],
];
const HOLDOUT_OPTIONS = [0.2, 0.3, 0.4];

interface Saved {
  markets: string[];
  contracts: BacktestContract[];
  directions: BacktestDirection[];
  streakMin: string;
  streakMax: string;
  historyHours: number;
  holdout: number;
  rescanMinutes: string;
  payoutPct: string;
  stake: string;
  stakeMode: StakeMode;
  multiplier: string;
  maxSteps: string;
  takeProfit: string;
  stopLoss: string;
  tradesBeforeRescan: string;
  tradeMode: 'once' | 'untilTp';
  nearStopLoss: 'stop' | 'shrink';
  practiceForce: boolean;
  handoffEnabled: boolean;
  handoffPreset: string;
}

const DEFAULTS: Saved = {
  markets: MARKETS,
  contracts: CONTRACTS,
  directions: ['opposite', 'same'],
  streakMin: '3',
  streakMax: '9',
  historyHours: 168,
  holdout: 0.3,
  rescanMinutes: '15',
  payoutPct: '95.4',
  stake: '0.35',
  stakeMode: 'flat',
  multiplier: '2.1',
  maxSteps: '0',
  takeProfit: '1',
  stopLoss: '3',
  tradesBeforeRescan: '20',
  tradeMode: 'once',
  nearStopLoss: 'stop',
  practiceForce: false,
  handoffEnabled: false,
  handoffPreset: 'DEC',
};

interface AutoTraderViewProps {
  ws: DerivWS | null;
  isConnected: boolean;
  isAuthenticated: boolean;
  accountType: 'demo' | 'real' | null;
  balance: number | null;
  currency: string;
  symbols: ActiveSymbol[];
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const shortName = (code: string) => (SYMBOL_DISPLAY_NAMES[code] || code).replace(' Index', '').replace('Volatility', 'Vol');

function Chip({ on, onClick, disabled, children }: { on: boolean; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'rounded-full border px-3 py-1 text-xs font-semibold transition-colors disabled:opacity-50',
        on ? 'border-primary bg-primary/20 text-primary' : 'border-border bg-background/40 text-muted-foreground hover:text-foreground'
      )}
    >
      {children}
    </button>
  );
}

export function AutoTraderView({ ws, isConnected, isAuthenticated, accountType, balance, currency, symbols }: AutoTraderViewProps) {
  const [cfg, setCfg] = useState<Saved>(DEFAULTS);
  const [restored, setRestored] = useState(false);
  const [allowReal, setAllowReal] = useState(false);
  const [confirmingReal, setConfirmingReal] = useState(false);
  const [saved, setSaved] = useState<Record<string, number>>({});
  const [confirmingClear, setConfirmingClear] = useState(false);
  const set = <K extends keyof Saved>(key: K, value: Saved[K]) => setCfg((prev) => ({ ...prev, [key]: value }));
  const toggle = <T,>(list: T[], item: T) => (list.includes(item) ? list.filter((x) => x !== item) : [...list, item]);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) setCfg((prev) => ({ ...prev, ...(JSON.parse(raw) as Partial<Saved>) }));
    } catch {
      // Corrupt or unavailable storage — keep the defaults.
    }
    setRestored(true);
  }, []);
  useEffect(() => {
    if (!restored) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch {
      // Non-fatal.
    }
  }, [restored, cfg]);

  const router = useRouter();
  const bot = useAutoTrader({
    ws,
    isConnected,
    isAuthenticated,
    accountType,
    balance,
    currency,
    symbols,
    onHandoff: (h) => router.push(`/minerva?symbol=${encodeURIComponent(h.symbol)}`),
  });

  // Back from Minerva (take profit / stop loss): restart Auto with the saved
  // settings once connected and logged in. The next scan keeps to the
  // "Rescan every" setting, counted from when the last scan started.
  const resumeRef = useRef<{ reason: string; lastScanAt: number } | null>(null);
  const [resumeNote, setResumeNote] = useState('');
  const [returnReason, setReturnReason] = useState<'take-profit' | 'stop-loss' | null>(null);
  useEffect(() => {
    resumeRef.current = takeResume();
    if (resumeRef.current) {
      setReturnReason(resumeRef.current.reason === 'take-profit' ? 'take-profit' : 'stop-loss');
      setResumeNote(
        `Back from Minerva (${resumeRef.current.reason === 'take-profit' ? 'take profit' : 'stop loss'} hit). Next scan follows your "Rescan every" setting.`
      );
    }
  }, []);

  // How much history is saved in this browser; refreshed after every scan.
  useEffect(() => {
    let alive = true;
    void storedHours(MARKETS).then((h) => alive && setSaved(h));
    return () => {
      alive = false;
    };
  }, [bot.scanNo]);
  const clearSaved = async () => {
    await clearStoredTicks();
    setSaved(await storedHours(MARKETS));
    setConfirmingClear(false);
  };
  const busy = bot.running;
  const isReal = accountType === 'real';

  const settings = (): AutoSettings => {
    const lo = Math.max(1, parseInt(cfg.streakMin, 10) || 3);
    const hi = Math.max(lo, parseInt(cfg.streakMax, 10) || lo);
    return {
      markets: cfg.markets,
      contracts: cfg.contracts,
      directions: cfg.directions,
      streakMin: lo,
      streakMax: hi,
      historyHours: cfg.historyHours,
      holdout: cfg.holdout,
      rescanMinutes: Math.max(1, parseFloat(cfg.rescanMinutes) || 15),
      payoutPct: Math.max(1, parseFloat(cfg.payoutPct) || 95.4),
      stake: parseFloat(cfg.stake) || 0,
      stakeMode: cfg.stakeMode,
      multiplier: Math.max(1, parseFloat(cfg.multiplier) || 1),
      maxSteps: Math.max(0, parseInt(cfg.maxSteps, 10) || 0),
      takeProfit: Math.max(0, parseFloat(cfg.takeProfit) || 0),
      stopLoss: Math.max(0, parseFloat(cfg.stopLoss) || 0),
      tradesBeforeRescan: Math.max(1, parseInt(cfg.tradesBeforeRescan, 10) || 20),
      tradeMode: cfg.tradeMode,
      nearStopLoss: cfg.nearStopLoss,
      practiceForce: cfg.practiceForce,
      handoffPreset: cfg.handoffEnabled ? cfg.handoffPreset.trim() : '',
      allowReal,
    };
  };

  const combos = useMemo(() => {
    const lo = Math.max(1, parseInt(cfg.streakMin, 10) || 3);
    const hi = Math.max(lo, parseInt(cfg.streakMax, 10) || lo);
    return countCombos(cfg.markets.length, { contracts: cfg.contracts, directions: cfg.directions, streakMin: lo, streakMax: hi, holdout: cfg.holdout, payoutPct: 95.4 });
  }, [cfg]);

  const scanPct = bot.progress.total ? ((bot.progress.index - 0.5) / bot.progress.total) * 100 : 0;
  const mins = Math.floor(bot.countdown / 60);
  const secs = String(bot.countdown % 60).padStart(2, '0');
  const winRate = bot.stats.trades ? bot.stats.wins / bot.stats.trades : null;
  const canStart = isConnected && isAuthenticated && !busy && (!isReal || allowReal);

  useEffect(() => {
    if (!resumeRef.current || !restored || !canStart || accountType === null) return;
    const s = settings();
    const firstScanAt = resumeRef.current.lastScanAt + s.rescanMinutes * 60_000;
    resumeRef.current = null;
    void bot.start(s, { firstScanAt });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restored, canStart, accountType]);

  const stopAll = () => {
    resumeRef.current = null;
    endLoop();
    setResumeNote('');
    setReturnReason(null);
    bot.stop();
  };

  // Countdown between scans: a big pinned card plus the browser tab title.
  const waiting = bot.running && bot.phase === 'waiting' && bot.countdown > 0;
  const waitTotal = Math.max(1, Math.round((Math.max(1, parseFloat(cfg.rescanMinutes) || 15)) * 60));
  const waitPct = Math.min(100, Math.max(0, ((waitTotal - bot.countdown) / waitTotal) * 100));
  const nextScanAt = waiting
    ? new Date(Date.now() + bot.countdown * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';
  const waitWhy =
    bot.waitReason === 'timer'
      ? `Back from Minerva · ${returnReason === 'stop-loss' ? 'stop loss' : 'take profit'} hit`
      : 'No combination passed · not trading';
  const baseTitleRef = useRef<string | null>(null);
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (waiting) {
      if (baseTitleRef.current === null) baseTitleRef.current = document.title;
      document.title = `Next scan ${mins}:${secs} · Centurium`;
    } else if (baseTitleRef.current !== null) {
      document.title = baseTitleRef.current;
      baseTitleRef.current = null;
    }
  }, [waiting, mins, secs]);
  useEffect(
    () => () => {
      if (baseTitleRef.current !== null && typeof document !== 'undefined') document.title = baseTitleRef.current;
    },
    []
  );

  const statusText =
    bot.phase === 'scanning'
      ? `Scanning ${bot.progress.name} (${bot.progress.index}/${bot.progress.total})…`
      : bot.phase === 'waiting'
        ? bot.waitReason === 'timer'
          ? `Waiting for the rescan timer. Next scan in ${mins}:${secs}.`
          : `No combination passed. Not trading. Rescanning in ${mins}:${secs}.`
        : bot.phase === 'watching' && bot.chosen
          ? `${bot.practiceActive ? 'Practice mode: ' : ''}Watching ${bot.chosen.symbolName} for the signal…`
          : bot.phase === 'trading'
            ? 'Trade open, waiting for the result…'
            : '';

  return (
    <div className="flex flex-col gap-4">
      <ConnectionAlarmBanner className="sticky top-[84px] z-40" />
      <BacktestPresetBar<Saved>
        storageKey="centurium:backtest-auto-presets"
        current={cfg}
        onApply={(p) => setCfg({ ...DEFAULTS, ...p })}
        disabled={busy}
        disabledReason="Stop Auto to load or change presets."
      />
      {waiting && (
        <div
          role="timer"
          aria-live="off"
          aria-label={`Next scan in ${mins} minutes ${secs} seconds`}
          className="sticky top-[84px] z-40 rounded-xl border-2 border-amber-500/70 bg-amber-950/85 p-4 shadow-lg backdrop-blur-md sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-1.5 text-sm font-medium text-amber-300">
                <Hourglass className="h-4 w-4" /> Next scan in
              </div>
              <div className="text-5xl font-semibold leading-tight tabular-nums text-white sm:text-6xl">
                {mins}:{secs}
              </div>
              <div className="text-sm text-amber-100/80">
                at {nextScanAt} · rescan every {Math.max(1, parseFloat(cfg.rescanMinutes) || 15)} min
              </div>
            </div>
            <div className="flex flex-col items-end gap-2 text-right">
              <div className="text-sm text-amber-100/90">{waitWhy}</div>
              <Button variant="destructive" size="sm" onClick={stopAll}>
                <Square className="mr-1.5 h-4 w-4" /> Stop
              </Button>
            </div>
          </div>
          <div className="mt-3 h-2 overflow-hidden rounded-full bg-amber-900/60">
            <div className="h-full bg-amber-400 transition-[width] duration-1000 ease-linear" style={{ width: `${waitPct}%` }} />
          </div>
        </div>
      )}
      <Card className="panel-glow bg-card/40 backdrop-blur-md">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-lg">
            <Radar className="h-5 w-5 text-primary" /> What to scan
            <span className="ml-auto text-xs font-normal text-muted-foreground">{combos} combinations</span>
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Tests every combination on older ticks, then re-checks the best on the newest ticks it held back. It only trades a combination that passes both. If none pass, it doesn&apos;t trade.
          </p>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Label className="w-20 text-xs uppercase text-muted-foreground">Markets</Label>
            {MARKETS.map((m) => (
              <Chip key={m} on={cfg.markets.includes(m)} disabled={busy} onClick={() => set('markets', toggle(cfg.markets, m))}>
                {shortName(m)}
              </Chip>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Label className="w-20 text-xs uppercase text-muted-foreground">Contracts</Label>
            {CONTRACTS.map((c) => (
              <Chip key={c} on={cfg.contracts.includes(c)} disabled={busy} onClick={() => set('contracts', toggle(cfg.contracts, c))}>
                {CONTRACT_LABELS[c].name}
              </Chip>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Label className="w-20 text-xs uppercase text-muted-foreground">Bet</Label>
            <Chip on={cfg.directions.includes('opposite')} disabled={busy} onClick={() => set('directions', toggle(cfg.directions, 'opposite' as BacktestDirection))}>
              Against the streak
            </Chip>
            <Chip on={cfg.directions.includes('same')} disabled={busy} onClick={() => set('directions', toggle(cfg.directions, 'same' as BacktestDirection))}>
              With the streak
            </Chip>
          </div>
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <div className="flex flex-col gap-1">
              <Label className="text-xs uppercase text-muted-foreground">Streak from</Label>
              <Input value={cfg.streakMin} onChange={(e) => set('streakMin', e.target.value)} inputMode="numeric" disabled={busy} />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs uppercase text-muted-foreground">Streak to</Label>
              <Input value={cfg.streakMax} onChange={(e) => set('streakMax', e.target.value)} inputMode="numeric" disabled={busy} />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs uppercase text-muted-foreground">History</Label>
              <Select value={String(cfg.historyHours)} onValueChange={(v) => set('historyHours', Number(v))} disabled={busy}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {HISTORY_OPTIONS.map(([h, label]) => (
                    <SelectItem key={h} value={String(h)}>{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs uppercase text-muted-foreground">Held back to re-check</Label>
              <Select value={String(cfg.holdout)} onValueChange={(v) => set('holdout', Number(v))} disabled={busy}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {HOLDOUT_OPTIONS.map((h) => (
                    <SelectItem key={h} value={String(h)}>Newest {h * 100}%</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs uppercase text-muted-foreground">Rescan every (min)</Label>
              <Input value={cfg.rescanMinutes} onChange={(e) => set('rescanMinutes', e.target.value)} inputMode="decimal" disabled={busy} />
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs uppercase text-muted-foreground">Payout on a win (%)</Label>
              <Input value={cfg.payoutPct} onChange={(e) => set('payoutPct', e.target.value)} inputMode="decimal" disabled={busy} />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border bg-background/40 px-3 py-2 text-xs text-muted-foreground">
            <span>
              Deriv keeps 24 hours of ticks. Saved in this browser:{' '}
              {MARKETS.map((m) => `${shortName(m)} ${((saved[m] ?? 0) / 24).toFixed(1)}d`).join(' · ')}
            </span>
            {!confirmingClear ? (
              <button type="button" className="ml-auto underline disabled:opacity-50" disabled={busy} onClick={() => setConfirmingClear(true)}>
                Clear saved history
              </button>
            ) : (
              <span className="ml-auto flex items-center gap-2">
                Clear all saved ticks?
                <button type="button" className="font-semibold text-red-400 underline" onClick={() => void clearSaved()}>Yes, clear</button>
                <button type="button" className="underline" onClick={() => setConfirmingClear(false)}>Cancel</button>
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      {(bot.scan || bot.phase === 'scanning') && (
        <Card className="bg-card/40 backdrop-blur-md">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center text-base">
              Scan results
              {bot.scanNo > 0 && <span className="ml-auto text-xs font-normal text-muted-foreground">Scan {bot.scanNo}</span>}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {bot.phase === 'scanning' && (
              <div className="flex flex-col gap-2 rounded-lg border bg-background/40 p-3">
                <div className="flex justify-between text-xs text-muted-foreground">
                  <span>Downloading {bot.progress.name}</span>
                  <span className="font-semibold text-foreground">
                    {bot.progress.fresh.toLocaleString()} new ticks · market {bot.progress.index}/{bot.progress.total}
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-muted">
                  <div className="h-full bg-primary transition-all" style={{ width: `${scanPct}%` }} />
                </div>
              </div>
            )}
            {bot.scan && (
              <>
                <div className="max-h-72 overflow-y-auto text-sm">
                  <div className="sticky top-0 grid grid-cols-[2.4fr_1fr_1fr_1.3fr] gap-2 border-b bg-card/90 py-1.5 text-xs text-muted-foreground backdrop-blur">
                    <span>Combination (best first)</span>
                    <span>Older ticks</span>
                    <span>Re-check</span>
                    <span className="text-right">Double check</span>
                  </div>
                  {bot.scan.ranked.slice(0, 12).map((c) => (
                    <div key={c.id} className="grid grid-cols-[2.4fr_1fr_1fr_1.3fr] gap-2 border-b border-border/50 py-1.5 tabular-nums">
                      <span className="min-w-0">
                        <span className="font-medium">{shortName(c.symbol)} · {CONTRACT_LABELS[c.contract].name}</span>
                        <span className="block truncate text-xs text-muted-foreground">{describeCombo(c)}</span>
                      </span>
                      <span>{pct(c.train.winRate)}<span className="block text-xs text-muted-foreground">{c.train.trades} signals</span></span>
                      <span>{pct(c.test.winRate)}<span className="block text-xs text-muted-foreground">{c.test.trades} signals</span></span>
                      <span className={cn('text-right text-xs font-semibold', c.passes ? 'text-emerald-400' : 'text-red-400')}>
                        {c.passes ? 'Passed' : c.failReason}
                      </span>
                    </div>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  Break-even {pct(bot.scan.breakEven)}. To pass, a combination needs at least {MIN_TRAIN_TRADES} signals and a z-score of {bot.scan.trainBar.toFixed(2)}+ on older ticks (the bar is raised because {bot.scan.combos} were tested), then at least {MIN_TEST_TRADES} signals and {bot.scan.testBar.toFixed(2)}+ on the held-back ticks.
                </p>
                {bot.scan.passed.length > 0 ? (
                  <p className="flex items-start gap-2 rounded-lg border border-emerald-500/50 bg-emerald-500/10 p-3 text-sm font-medium text-emerald-400">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                    {bot.scan.passed.length} passed. Best: {bot.scan.passed[0].symbolName}, {CONTRACT_LABELS[bot.scan.passed[0].contract].name}, {describeCombo(bot.scan.passed[0])}.
                  </p>
                ) : (
                  <p className="flex items-start gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm font-medium text-amber-400">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    No combination passed the double check, so the bot won&apos;t trade on this scan.
                  </p>
                )}
              </>
            )}
          </CardContent>
        </Card>
      )}

      <Card className="bg-card/40 backdrop-blur-md">
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base">
            Trading
            {accountType && (
              <span className={cn('rounded-full px-2.5 py-0.5 text-xs font-semibold', isReal ? 'bg-red-500/15 text-red-400' : 'bg-emerald-500/15 text-emerald-400')}>
                {isReal ? 'Real account' : 'Demo account'}
              </span>
            )}
            {balance !== null && <span className="ml-auto text-xs font-normal text-muted-foreground">Balance {balance.toFixed(2)} {currency}</span>}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-7">
            <div className="flex flex-col gap-1">
              <Label className="text-xs uppercase text-muted-foreground">Staking</Label>
              <Select value={cfg.stakeMode} onValueChange={(v) => set('stakeMode', v as StakeMode)} disabled={busy}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="flat">Flat</SelectItem>
                  <SelectItem value="martingale">Martingale</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {(
              [
                ['Stake', 'stake', true],
                ['Martingale ×', 'multiplier', cfg.stakeMode === 'martingale'],
                ['Reset after losses', 'maxSteps', cfg.stakeMode === 'martingale'],
                ['Take profit', 'takeProfit', true],
                ['Stop loss', 'stopLoss', true],
                ['Rescan after trades', 'tradesBeforeRescan', cfg.tradeMode === 'once'],
              ] as const
            ).map(([label, key, enabled]) => (
              <div key={key} className="flex flex-col gap-1">
                <Label className="text-xs uppercase text-muted-foreground">{label}</Label>
                <Input value={cfg[key]} onChange={(e) => set(key, e.target.value)} inputMode="decimal" disabled={busy || !enabled} />
              </div>
            ))}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <Label className="text-xs uppercase text-muted-foreground">Trades per signal</Label>
              <Select value={cfg.tradeMode} onValueChange={(v) => set('tradeMode', v as Saved['tradeMode'])} disabled={busy}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="once">Once per signal</SelectItem>
                  <SelectItem value="untilTp">Until take profit</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                {cfg.tradeMode === 'once'
                  ? 'One trade on the tick after each signal, then wait for the next signal.'
                  : 'After a signal, keep trading the same bet on the next ticks until take profit or stop loss. Only the first trade is backed by the scan; follow-ups are ordinary 50/50 trades.'}
              </p>
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs uppercase text-muted-foreground">If a loss would pass the stop loss</Label>
              <Select value={cfg.nearStopLoss} onValueChange={(v) => set('nearStopLoss', v as Saved['nearStopLoss'])} disabled={busy}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="stop">Stop before the trade</SelectItem>
                  <SelectItem value="shrink">Lower the stake to fit</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                Checked before every trade, so the session never loses more than the stop loss.
              </p>
            </div>
          </div>

          <div
            className={cn(
              'flex flex-col gap-2 rounded-lg border p-3 text-sm',
              cfg.handoffEnabled && !isReal ? 'border-primary/50 bg-primary/10 text-primary' : 'bg-background/40 text-muted-foreground',
              isReal && 'opacity-60'
            )}
          >
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 accent-[hsl(var(--primary))]"
                checked={cfg.handoffEnabled && !isReal}
                onChange={(e) => {
                  set('handoffEnabled', e.target.checked);
                  if (!e.target.checked) endLoop();
                }}
                disabled={busy || isReal}
              />
              <span>
                <span className="font-semibold">Hand off to Minerva</span>
                <span className="block text-xs">
                  {isReal
                    ? 'Only available on a demo account.'
                    : 'After each scan, open Minerva on the top Even/Odd or Over/Under row (Rise/Fall skipped), load the preset below, set Trade 1 to that contract and start. Comes back to rescan when Minerva hits take profit or stop loss. The row is used whether or not it passed.'}
                </span>
              </span>
            </label>
            <div className="grid items-end gap-3 sm:grid-cols-[10rem_1fr]">
              <div className="flex flex-col gap-1">
                <Label className="text-xs uppercase text-muted-foreground">Minerva preset</Label>
                <Input
                  value={cfg.handoffPreset}
                  onChange={(e) => set('handoffPreset', e.target.value)}
                  disabled={busy || isReal || !cfg.handoffEnabled}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                Stake, multiplier, streak, Trend/Counter, take profit, stop loss and run mode all come from this preset. The Trading settings above aren&apos;t used while this is on.
              </p>
            </div>
          </div>

          <label
            className={cn(
              'flex items-start gap-2 rounded-lg border p-3 text-sm',
              cfg.practiceForce && !isReal ? 'border-amber-500/50 bg-amber-500/10 text-amber-400' : 'bg-background/40 text-muted-foreground',
              isReal && 'opacity-60'
            )}
          >
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 accent-[hsl(var(--primary))]"
              checked={cfg.practiceForce && !isReal}
              onChange={(e) => set('practiceForce', e.target.checked)}
              disabled={busy || isReal}
            />
            <span>
              <span className="font-semibold">Practice: trade the top-ranked setup even if it failed</span>
              <span className="block text-xs">
                {isReal
                  ? 'Only available on a demo account.'
                  : 'Demo only. When nothing passes the double check, the bot trades the best-looking setup anyway so you can watch signals, martingale, take profit and stop loss in action. These trades have no proven edge; expect them to lose slowly over time.'}
              </span>
            </span>
          </label>

          {isReal && !allowReal && (
            <div className="flex flex-col gap-2 rounded-lg border border-red-500/50 bg-red-500/10 p-3 text-sm text-red-400">
              <p className="flex items-start gap-2 font-medium">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                You&apos;re on a real account. Auto trades only on demo (including your practice balance) unless you turn on real-account trading.
              </p>
              {!confirmingReal ? (
                <Button variant="outline" size="sm" className="self-start" onClick={() => setConfirmingReal(true)}>
                  Turn on real-account trading
                </Button>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span>Auto will place trades with real money. Continue?</span>
                  <Button variant="destructive" size="sm" onClick={() => { setAllowReal(true); setConfirmingReal(false); }}>
                    Yes, trade real money
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setConfirmingReal(false)}>Cancel</Button>
                </div>
              )}
            </div>
          )}
          {isReal && allowReal && (
            <p className="flex items-center gap-2 text-xs text-red-400">
              <ShieldAlert className="h-3.5 w-3.5" /> Real-account trading is on for this visit.
              <button type="button" className="underline" onClick={() => setAllowReal(false)} disabled={busy}>Turn off</button>
            </p>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <Button disabled={!canStart || Number(cfg.stake) < MIN_STAKE} onClick={() => void bot.start(settings())}>
              <Play className="mr-2 h-4 w-4" /> {busy ? 'Auto running…' : 'Start auto'}
            </Button>
            <Button variant="destructive" disabled={!busy && !resumeNote} onClick={stopAll}>
              <Square className="mr-2 h-4 w-4" /> Stop
            </Button>
          </div>
          {!isAuthenticated && <p className="text-xs text-muted-foreground">Log in to trade. You can still use the Manual test tab without an account.</p>}
          {resumeNote && !waiting && <p className="rounded-lg border border-primary/50 bg-primary/10 p-3 text-sm font-medium text-primary">{resumeNote}</p>}
          {statusText && !waiting && <p className="rounded-lg border bg-background/40 p-3 text-sm font-medium">{statusText}</p>}

          <div className="grid grid-cols-2 gap-2 text-center text-sm sm:grid-cols-4">
            <div className="rounded-lg border bg-background/40 p-2"><div className="text-xs text-muted-foreground">Trades</div><b>{bot.stats.trades}</b></div>
            <div className="rounded-lg border bg-background/40 p-2"><div className="text-xs text-muted-foreground">Win rate</div><b>{winRate === null ? '—' : pct(winRate)}</b></div>
            <div className="rounded-lg border bg-background/40 p-2">
              <div className="text-xs text-muted-foreground">P/L</div>
              <b className={bot.stats.profit >= 0 ? 'text-emerald-400' : 'text-red-400'}>{bot.stats.profit.toFixed(2)} {currency}</b>
            </div>
            <div className="rounded-lg border bg-background/40 p-2">
              <div className="text-xs text-muted-foreground">Watching</div>
              <b className="text-xs">
                {bot.chosen ? `${shortName(bot.chosen.symbol)} · ${CONTRACT_LABELS[bot.chosen.contract].name} · ${bot.chosen.streak}` : 'Nothing yet'}
              </b>
              {bot.chosen && bot.practiceActive && <div className="text-[11px] font-semibold text-amber-400">Practice · not proven</div>}
            </div>
          </div>

          {bot.log.length > 0 && (
            <div className="max-h-56 overflow-y-auto rounded-lg border bg-background/40 p-2 text-xs">
              {bot.log.map((l) => (
                <div
                  key={l.id}
                  className={cn(
                    l.kind === 'win' && 'text-emerald-400',
                    l.kind === 'loss' && 'text-red-400',
                    l.kind === 'error' && 'text-amber-400',
                    l.kind === 'pass' && 'text-sky-400'
                  )}
                >
                  {new Date(l.time).toLocaleTimeString()} — {l.text}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
