'use client';

import { useEffect, useMemo, useState } from 'react';
import { FlaskConical, Play, Square, AlertTriangle, CheckCircle2, XCircle, Info } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';
import { pipSizeFromPip } from '@/lib/digit-stats';
import { SYMBOL_DISPLAY_NAMES } from '@/lib/active-symbols-display-names';
import { useBacktest } from '@/hooks/use-backtest';
import { AutoTraderView } from '@/components/custom/auto-trader-view';
import { BacktestPresetBar } from '@/components/custom/backtest-preset-bar';
import { isLoopActive } from '@/lib/minerva-handoff';
import {
  CONTRACT_LABELS,
  STREAK_WORDS,
  MIN_STAKE,
  MIN_SIGNALS_FOR_VERDICT,
  type BacktestContract,
  type BacktestDirection,
  type BacktestResult,
  type StakeMode,
} from '@/lib/backtest';
import type { ActiveSymbol, DerivWS } from '@deriv/core';

const STORAGE_KEY = 'centurium:backtest-settings';
const DEFAULT_SYMBOL = 'R_100';
const VOL_SYMBOL = /^(R_\d+|1HZ\d+V)$/;
const HISTORY_OPTIONS: [number, string][] = [
  [6, 'Last 6 hours'],
  [12, 'Last 12 hours'],
  [24, 'Last 24 hours'],
  [72, 'Up to 3 days (saved)'],
  [168, 'Up to 7 days (saved)'],
];

interface SavedSettings {
  symbol: string;
  historyHours: number;
  contract: BacktestContract;
  direction: BacktestDirection;
  streakLength: string;
  continueWhileStreak: boolean;
  stakeMode: StakeMode;
  baseStake: string;
  multiplier: string;
  maxSteps: string;
  startBalance: string;
  payoutPct: string;
}

const DEFAULTS: SavedSettings = {
  symbol: DEFAULT_SYMBOL,
  historyHours: 24,
  contract: 'evenodd',
  direction: 'opposite',
  streakLength: '7',
  continueWhileStreak: false,
  stakeMode: 'flat',
  baseStake: '0.35',
  multiplier: '2.1',
  maxSteps: '0',
  startBalance: '10',
  payoutPct: '95.4',
};

interface BacktestViewProps {
  ws: DerivWS | null;
  isConnected: boolean;
  symbols: ActiveSymbol[];
  currency: string;
  isAuthenticated: boolean;
  accountType: 'demo' | 'real' | null;
  balance: number | null;
}

type Tab = 'manual' | 'auto';

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const money = (x: number, currency: string) => `${x < 0 ? '−' : ''}${Math.abs(x).toFixed(2)} ${currency}`;

function symbolName(code: string, symbols: ActiveSymbol[]): string {
  const s = symbols.find((x) => x.underlying_symbol === code);
  return s?.underlying_symbol_name || SYMBOL_DISPLAY_NAMES[code] || code;
}

export function BacktestView({ ws, isConnected, symbols, currency, isAuthenticated, accountType, balance }: BacktestViewProps) {
  const [tab, setTab] = useState<Tab>('manual');
  // Coming back from a Minerva handoff: open the Auto tab so the rescan is visible.
  useEffect(() => {
    if (isLoopActive()) setTab('auto');
  }, []);
  const [cfg, setCfg] = useState<SavedSettings>(DEFAULTS);
  const [restored, setRestored] = useState(false);
  const set = <K extends keyof SavedSettings>(key: K, value: SavedSettings[K]) =>
    setCfg((prev) => ({ ...prev, [key]: value }));

  // Restore saved settings after mount so server and client markup match.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) setCfg((prev) => ({ ...prev, ...(JSON.parse(raw) as Partial<SavedSettings>) }));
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
      // Non-fatal — settings just won't persist this time.
    }
  }, [restored, cfg]);

  const markets = useMemo(() => {
    const vol = symbols.filter((s) => VOL_SYMBOL.test(s.underlying_symbol));
    return vol.length > 0 ? vol : [];
  }, [symbols]);

  const bt = useBacktest({ ws, isConnected });
  const loading = bt.phase === 'loading';
  const labels = CONTRACT_LABELS[cfg.contract];

  const runIt = () => {
    const market = symbols.find((s) => s.underlying_symbol === cfg.symbol);
    // Volatility indices quote to 2 decimals (R_100) or more; default to 2.
    const pipSize = market ? pipSizeFromPip(market.pip_size) : 2;
    void bt.run(cfg.symbol, pipSize, cfg.historyHours, {
      contract: cfg.contract,
      direction: cfg.direction,
      streakLength: Math.max(1, parseInt(cfg.streakLength, 10) || 1),
      continueWhileStreak: cfg.continueWhileStreak,
      stakeMode: cfg.stakeMode,
      baseStake: Math.max(MIN_STAKE, parseFloat(cfg.baseStake) || MIN_STAKE),
      multiplier: Math.max(1, parseFloat(cfg.multiplier) || 1),
      maxSteps: Math.max(0, parseInt(cfg.maxSteps, 10) || 0),
      startBalance: Math.max(MIN_STAKE, parseFloat(cfg.startBalance) || 10),
      payoutPct: Math.max(1, parseFloat(cfg.payoutPct) || 95.4),
    });
  };

  const r = bt.result;

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-4 py-6">
      <ToggleGroup
        type="single"
        value={tab}
        onValueChange={(v) => v && setTab(v as Tab)}
        className="self-start rounded-full bg-muted/60 p-1"
      >
        <ToggleGroupItem value="manual" className="rounded-full px-4 text-xs font-semibold data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
          Manual test
        </ToggleGroupItem>
        <ToggleGroupItem value="auto" className="rounded-full px-4 text-xs font-semibold data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
          Auto scan and trade
        </ToggleGroupItem>
      </ToggleGroup>

      {/* Both tabs stay mounted so a running Auto session survives switching tabs. */}
      <div className={cn(tab === 'auto' && 'hidden')}>
        <BacktestPresetBar<SavedSettings>
          storageKey="centurium:backtest-manual-presets"
          current={cfg}
          onApply={(p) => setCfg({ ...DEFAULTS, ...p })}
          disabled={loading}
          disabledReason="Wait for the test to finish to load or change presets."
        />
        <div className="h-4" />
      <div className="flex flex-col gap-4">
      <Card className="panel-glow bg-card/40 backdrop-blur-md">
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-lg">
            <FlaskConical className="h-5 w-5 text-primary" /> Backtest
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Test a streak rule on real past ticks before you risk money on it. Places no trades and works without logging in. Deriv only keeps 24 hours of ticks; longer history builds up in this browser each day you use it. Your settings are saved on this device.
          </p>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="flex flex-col gap-1">
              <Label className="text-xs uppercase text-muted-foreground">Market</Label>
              <Select value={cfg.symbol} onValueChange={(v) => set('symbol', v)} disabled={loading}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder={symbolName(cfg.symbol, symbols)}>{symbolName(cfg.symbol, symbols)}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {(markets.length ? markets : [{ underlying_symbol: DEFAULT_SYMBOL } as ActiveSymbol]).map((m) => (
                    <SelectItem key={m.underlying_symbol} value={m.underlying_symbol}>
                      {symbolName(m.underlying_symbol, symbols)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs uppercase text-muted-foreground">History</Label>
              <Select value={String(cfg.historyHours)} onValueChange={(v) => set('historyHours', Number(v))} disabled={loading}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {HISTORY_OPTIONS.map(([h, label]) => (
                    <SelectItem key={h} value={String(h)}>{label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs uppercase text-muted-foreground">Contract</Label>
              <Select value={cfg.contract} onValueChange={(v) => set('contract', v as BacktestContract)} disabled={loading}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(Object.keys(CONTRACT_LABELS) as BacktestContract[]).map((c) => (
                    <SelectItem key={c} value={c}>{CONTRACT_LABELS[c].name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <Label className="text-xs uppercase text-muted-foreground">Payout on a win (%)</Label>
              <Input value={cfg.payoutPct} onChange={(e) => set('payoutPct', e.target.value)} inputMode="decimal" disabled={loading} />
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-lg border bg-background/40 p-3">
            <Label className="text-xs uppercase text-muted-foreground">Rule</Label>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>After</span>
              <Input
                className="h-8 w-16 text-center"
                value={cfg.streakLength}
                onChange={(e) => set('streakLength', e.target.value)}
                inputMode="numeric"
                disabled={loading}
              />
              <span>{cfg.contract === 'risefall' ? 'rises or falls' : 'of the same side'} in a row, bet</span>
              <ToggleGroup
                type="single"
                value={cfg.direction}
                onValueChange={(v) => v && !loading && set('direction', v as BacktestDirection)}
                className="rounded-full bg-muted/60 p-1"
              >
                <ToggleGroupItem value="opposite" className="rounded-full px-3 text-xs font-semibold data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
                  The opposite
                </ToggleGroupItem>
                <ToggleGroupItem value="same" className="rounded-full px-3 text-xs font-semibold data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
                  The same
                </ToggleGroupItem>
              </ToggleGroup>
            </div>
            <label className="flex items-center gap-2 text-sm text-muted-foreground">
              <input
                type="checkbox"
                className="h-4 w-4 accent-[hsl(var(--primary))]"
                checked={cfg.continueWhileStreak}
                onChange={(e) => set('continueWhileStreak', e.target.checked)}
                disabled={loading}
              />
              Keep betting on every extra tick while the streak carries on
            </label>
            <p className="text-xs text-muted-foreground">
              Example: after {cfg.streakLength || 'N'} {STREAK_WORDS[cfg.contract].B} in a row, bet{' '}
              {cfg.direction === 'opposite' ? labels.A : labels.B} on the next tick.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <div className="flex flex-col gap-1">
              <Label className="text-xs uppercase text-muted-foreground">Staking</Label>
              <Select value={cfg.stakeMode} onValueChange={(v) => set('stakeMode', v as StakeMode)} disabled={loading}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="flat">Flat</SelectItem>
                  <SelectItem value="martingale">Martingale</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {(
              [
                ['Stake', 'baseStake', true],
                ['Martingale ×', 'multiplier', cfg.stakeMode === 'martingale'],
                ['Reset after losses (0 = never)', 'maxSteps', cfg.stakeMode === 'martingale'],
                ['Start balance', 'startBalance', true],
              ] as const
            ).map(([label, key, enabled]) => (
              <div key={key} className="flex flex-col gap-1">
                <Label className="text-xs uppercase text-muted-foreground">{label}</Label>
                <Input
                  value={cfg[key]}
                  onChange={(e) => set(key, e.target.value)}
                  inputMode="decimal"
                  disabled={loading || !enabled}
                />
              </div>
            ))}
          </div>

          {loading && (
            <div className="flex flex-col gap-2 rounded-lg border bg-background/40 p-3">
              <div className="flex justify-between text-xs text-muted-foreground">
                <span>Downloading new ticks for {symbolName(cfg.symbol, symbols)}</span>
                <span className="font-semibold text-foreground">{bt.loaded.fresh.toLocaleString()} new ticks</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-muted">
                <div className="h-full w-1/3 animate-pulse bg-primary" />
              </div>
            </div>
          )}
          {bt.phase === 'error' && (
            <p className="rounded-lg border border-red-500/50 bg-red-500/10 p-3 text-sm font-medium text-red-400">{bt.error}</p>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <Button disabled={!isConnected || loading} onClick={runIt}>
              <Play className="mr-2 h-4 w-4" /> {loading ? 'Running…' : 'Run backtest'}
            </Button>
            <Button variant="destructive" disabled={!loading} onClick={bt.stop}>
              <Square className="mr-2 h-4 w-4" /> Stop
            </Button>
          </div>
          {!isConnected && <p className="text-xs text-muted-foreground">Connecting to Deriv…</p>}
        </CardContent>
      </Card>

      {r && <BacktestResults r={r} currency={currency} symbol={symbolName(cfg.symbol, symbols)} />}
      </div>
      </div>

      <div className={cn(tab === 'manual' && 'hidden')}>
        <AutoTraderView
          ws={ws}
          isConnected={isConnected}
          isAuthenticated={isAuthenticated}
          accountType={accountType}
          balance={balance}
          currency={currency}
          symbols={symbols}
        />
      </div>
    </div>
  );
}

function Verdict({ r }: { r: BacktestResult }) {
  const map = {
    edge: {
      icon: CheckCircle2,
      cls: 'border-emerald-500/50 bg-emerald-500/10 text-emerald-400',
      text: `Possible edge: the win rate beats break-even by more than chance would explain. Re-run it on fresh ticks before trusting it.`,
    },
    'no-edge': {
      icon: AlertTriangle,
      cls: 'border-amber-500/50 bg-amber-500/10 text-amber-400',
      text: `No edge found: the win rate is within normal chance of break-even, so the payout will wear the balance down over time.`,
    },
    losing: {
      icon: XCircle,
      cls: 'border-red-500/50 bg-red-500/10 text-red-400',
      text: `Losing rule: the win rate is clearly below the ${pct(r.breakEven)} needed to break even.`,
    },
    'too-few': {
      icon: Info,
      cls: 'border-border bg-background/40 text-muted-foreground',
      text: `Only ${r.trades} signals, which is too few to judge (need at least ${MIN_SIGNALS_FOR_VERDICT}). Test more ticks or a shorter streak.`,
    },
  }[r.verdict];
  const Icon = map.icon;
  return (
    <p className={cn('flex items-start gap-2 rounded-lg border p-3 text-sm font-medium', map.cls)}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" /> {map.text}
    </p>
  );
}

function BalanceCurve({ values, start }: { values: number[]; start: number }) {
  const W = 600;
  const H = 140;
  const min = Math.min(start, ...values);
  const max = Math.max(start, ...values);
  const span = max - min || 1;
  const x = (i: number) => (values.length > 1 ? (i / (values.length - 1)) * W : 0);
  const y = (v: number) => H - 6 - ((v - min) / span) * (H - 12);
  const points = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const end = values[values.length - 1];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-36 w-full" preserveAspectRatio="none" role="img" aria-label="Balance over the test">
      <line x1={0} x2={W} y1={y(start)} y2={y(start)} stroke="currentColor" className="text-muted-foreground/40" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        className={end >= start ? 'text-emerald-400' : 'text-red-400'}
        points={points}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function BacktestResults({ r, currency, symbol }: { r: BacktestResult; currency: string; symbol: string }) {
  const hours = r.toTime && r.fromTime ? (r.toTime - r.fromTime) / 3600 : 0;
  const tiles: [string, string, string?, string?][] = [
    ['Signals', r.trades.toLocaleString(), `${r.wins} won · ${r.losses} lost`],
    ['Win rate', pct(r.winRate), `Break-even ${pct(r.breakEven)}`],
    ['Net profit', money(r.netProfit, currency), `End balance ${r.finalBalance.toFixed(2)}`, r.netProfit >= 0 ? 'text-emerald-400' : 'text-red-400'],
    ['Longest loss run', String(r.longestLossRun), `Biggest stake ${r.biggestStake.toFixed(2)}`],
    ['Lowest balance', r.lowestBalance.toFixed(2), r.bustedAtTrade !== null ? `Wiped out at trade ${r.bustedAtTrade}` : 'Never wiped out', r.bustedAtTrade !== null ? 'text-red-400' : undefined],
  ];

  return (
    <>
      <Card className="bg-card/40 backdrop-blur-md">
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Results</CardTitle>
          <p className="text-xs text-muted-foreground">
            {r.ticks.toLocaleString()} ticks of {symbol}
            {hours > 0 && ` · about ${hours < 48 ? `${hours.toFixed(1)} hours` : `${(hours / 24).toFixed(1)} days`} of history`}
            {r.fromTime > 0 && ` · ${new Date(r.fromTime * 1000).toLocaleString()} to ${new Date(r.toTime * 1000).toLocaleString()}`}
          </p>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {tiles.map(([label, value, sub, cls]) => (
              <div key={label} className="rounded-lg border bg-background/40 p-3">
                <div className="text-xs text-muted-foreground">{label}</div>
                <div className={cn('text-xl font-semibold tabular-nums', cls)}>{value}</div>
                {sub && <div className="text-[11px] text-muted-foreground">{sub}</div>}
              </div>
            ))}
          </div>
          <Verdict r={r} />
          {r.curve.length > 1 && (
            <div className="rounded-lg border bg-background/40 p-3">
              <div className="mb-1 text-xs text-muted-foreground">Balance over the test (dashed line = start)</div>
              <BalanceCurve values={r.curve} start={r.curve[0]} />
            </div>
          )}
        </CardContent>
      </Card>

      {r.recent.length > 0 && (
        <Card className="bg-card/40 backdrop-blur-md">
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Last {r.recent.length} signal trades</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="max-h-80 overflow-y-auto text-sm">
              <div className="sticky top-0 grid grid-cols-6 gap-2 border-b bg-card/90 py-1.5 text-xs text-muted-foreground backdrop-blur">
                <span>#</span><span>Time</span><span>Streak</span><span>Bet</span><span>Stake</span><span className="text-right">Result</span>
              </div>
              {r.recent.map((t) => (
                <div key={t.n} className="grid grid-cols-6 gap-2 border-b border-border/50 py-1.5 tabular-nums">
                  <span className="text-muted-foreground">{t.n}</span>
                  <span>{t.time ? new Date(t.time * 1000).toLocaleTimeString() : '—'}</span>
                  <span>{t.streak} {STREAK_WORDS[r.contract][t.streakSide]}</span>
                  <span>{CONTRACT_LABELS[r.contract][t.bet]}{t.outcomeDigit !== null ? ` → ${t.outcomeDigit}` : ''}</span>
                  <span>{t.stake.toFixed(2)}</span>
                  <span className={cn('text-right', t.win ? 'text-emerald-400' : 'text-red-400')}>
                    {t.profit >= 0 ? '+' : '−'}{Math.abs(t.profit).toFixed(2)}
                  </span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </>
  );
}
