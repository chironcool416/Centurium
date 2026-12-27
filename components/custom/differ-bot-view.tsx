'use client';

import { useEffect, useState } from 'react';
import type { DerivWS } from '@deriv/core';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DigitStatsBar } from '@/components/digit-stats-bar';
import { getLastDigit } from '@/lib/digit-stats';
import { SymbolSelector } from '@/components/custom/symbol-selector';
import type { useDigitsTrading } from '@/hooks/use-digits-trading';
import { useSequenceDifferBot } from '@/hooks/use-sequence-differ-bot';

const KEY = 'differ-sequence-settings';
const DEFAULTS = {
  stages: [{ count: '3', seconds: '0' }, { count: '2', seconds: '20' }, { count: '1', seconds: '10' }],
  target: 'any', stake: '1', takeProfit: '5', stopLoss: '10',
  multiplier: '2', startAfter: '0', maxStake: '10',
};

interface Props {
  ws: DerivWS | null;
  trading: ReturnType<typeof useDigitsTrading>;
  isAuthenticated: boolean;
  currency: string;
  balance: number | null;
}

export function DifferBotView({ ws, trading, isAuthenticated, currency, balance }: Props) {
  const [form, setForm] = useState(DEFAULTS);
  const bot = useSequenceDifferBot({
    ws, currency, balance,
    isConnected: trading.isConnected,
    currentTick: trading.currentTick,
    pipSize: trading.pipSize,
    symbol: trading.activeSymbol?.underlying_symbol,
  });

  useEffect(() => {
    try {
      const saved = localStorage.getItem(KEY);
      if (saved) setForm({ ...DEFAULTS, ...JSON.parse(saved) });
    } catch {}
  }, []);

  const update = (patch: Partial<typeof DEFAULTS>) => {
    const next = { ...form, ...patch };
    setForm(next);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch {}
  };
  const setStage = (i: number, key: 'count' | 'seconds', value: string) =>
    update({ stages: form.stages.map((s, j) => (j === i ? { ...s, [key]: value } : s)) });

  const stages = form.stages.map((s) => ({ count: Number(s.count), seconds: Number(s.seconds) }));
  const valid =
    stages.every((s, i) => Number.isInteger(s.count) && s.count >= 1 && (i === 0 || s.seconds > 0)) &&
    Number(form.stake) >= 0.35 && Number(form.takeProfit) >= 0 && Number(form.stopLoss) >= 0 &&
    Number(form.multiplier) >= 1 && Number.isInteger(Number(form.startAfter)) && Number(form.startAfter) >= 0 &&
    Number(form.maxStake) >= Number(form.stake);

  const start = () =>
    bot.start({
      stages,
      target: form.target === 'any' ? null : Number(form.target),
      stake: Math.round(Number(form.stake) * 100) / 100,
      takeProfit: Number(form.takeProfit),
      stopLoss: Number(form.stopLoss),
      multiplier: Number(form.multiplier),
      startAfter: Number(form.startAfter),
      maxStake: Number(form.maxStake),
    });

  const number = (value: string, onChange: (v: string) => void, label: string) => (
    <Input type="number" inputMode="decimal" min={0} aria-label={label} className="w-20"
      value={value} disabled={bot.running} onChange={(e) => onChange(e.target.value)} />
  );

  return (
    <div className="mx-auto w-full max-w-xl space-y-4 p-4">
      <h1 className="text-xl font-semibold">Differ bot</h1>

      <fieldset disabled={bot.running || bot.trading}>
        <SymbolSelector symbols={trading.symbols} activeSymbol={trading.activeSymbol}
          onSymbolChange={trading.selectSymbol} />
      </fieldset>

      <section className="space-y-3 rounded-lg border border-border bg-card/70 p-4">
        <DigitStatsBar
          digitStats={trading.digitStats}
          lastDigit={trading.lastDigit}
          selectedDigit={form.target === 'any' ? -1 : Number(form.target)}
          onDigitSelect={(d) => { if (!bot.running) update({ target: String(d) }); }}
        />
        <div className="text-sm text-muted-foreground">Recent digits, newest on the right</div>
        <div className="flex justify-end gap-1 overflow-hidden" dir="ltr">
          {trading.prices.slice(-20).map((price, i, list) => (
            <span key={i} className={`flex h-7 w-7 shrink-0 items-center justify-center rounded border font-mono text-sm ${i === list.length - 1 ? 'border-primary text-primary' : 'border-border'}`}>
              {getLastDigit(price, trading.pipSize)}
            </span>
          ))}
        </div>
      </section>

      <section className="space-y-3 rounded-lg border border-border bg-card/70 p-4">
        <label className="flex items-center justify-between text-sm">
          Digit N
          <select className="rounded-md border border-border bg-background p-2" value={form.target}
            disabled={bot.running} onChange={(e) => update({ target: e.target.value })}>
            <option value="any">Any digit</option>
            {Array.from({ length: 10 }, (_, d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </label>

        {form.stages.map((s, i) => {
          const active = bot.running && bot.seq.stage === i;
          return (
            <div key={i} className={`flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm ${active ? 'border-primary' : 'border-border'}`}>
              <span className="w-28">{i === 0 ? 'Digit streak' : `Confirmation ${i}`}</span>
              {number(s.count, (v) => setStage(i, 'count', v), 'Consecutive count')}
              <span>in a row</span>
              {i > 0 && <>
                <span>within</span>
                {number(s.seconds, (v) => setStage(i, 'seconds', v), 'Time limit in seconds')}
                <span>s</span>
                <Button variant="ghost" size="sm" disabled={bot.running}
                  onClick={() => update({ stages: form.stages.filter((_, j) => j !== i) })}>Remove</Button>
              </>}
              {active && <span className="ml-auto text-primary">
                {bot.seq.run}/{s.count}
                {i > 0 && ` (${Math.max(0, bot.seq.deadline - bot.seq.lastEpoch)}s left)`}
              </span>}
            </div>
          );
        })}

        <Button variant="outline" size="sm" disabled={bot.running}
          onClick={() => update({ stages: [...form.stages, { count: '1', seconds: '10' }] })}>
          Add confirmation
        </Button>

        <div className="flex flex-wrap gap-3 text-sm">
          <label>Stake ({currency}){number(form.stake, (v) => update({ stake: v }), 'Stake')}</label>
          <label>Take profit{number(form.takeProfit, (v) => update({ takeProfit: v }), 'Take profit')}</label>
          <label>Stop loss{number(form.stopLoss, (v) => update({ stopLoss: v }), 'Stop loss')}</label>
          <label>Martingale multiplier{number(form.multiplier, (v) => update({ multiplier: v }), 'Martingale multiplier')}</label>
          <label>Losses before multiplying{number(form.startAfter, (v) => update({ startAfter: v }), 'Losses before multiplying')}</label>
          <label>Maximum stake{number(form.maxStake, (v) => update({ maxStake: v }), 'Maximum stake')}</label>
        </div>
      </section>

      {bot.running
        ? <Button className="w-full" variant="destructive" onClick={() => bot.stop()}>Stop bot</Button>
        : <Button className="w-full" onClick={start}
            disabled={!isAuthenticated || !valid || !trading.activeSymbol || bot.trading}>
            {isAuthenticated ? 'Start bot' : 'Log in to start'}
          </Button>}

      <p className="text-sm" role="status">
        {bot.trading ? 'Trade open. ' : ''}
        Wins {bot.stats.wins}, losses {bot.stats.losses}, P/L {bot.stats.pnl.toFixed(2)} {currency}
      </p>
      <h2 className="text-lg font-semibold">Logs</h2>
      <div className="max-h-72 overflow-auto rounded-lg border border-border bg-card/70">
        <table className="w-full text-left text-xs">
          <thead>
            <tr>{['Time', 'Differ', 'Exit digit', 'Stake', 'Profit'].map((h) => <th key={h} className="p-2">{h}</th>)}</tr>
          </thead>
          <tbody>
            {bot.trades.map((t) => (
              <tr key={t.id} className="border-t border-border">
                <td className="p-2">{t.time}</td>
                <td className="p-2">{t.digit}</td>
                <td className="p-2">{t.exit ?? '-'}</td>
                <td className="p-2">{t.stake.toFixed(2)}</td>
                <td className={`p-2 ${t.profit > 0 ? 'text-green-500' : 'text-red-500'}`}>{t.profit.toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {bot.trades.length === 0 && <p className="p-2 text-xs text-muted-foreground">No trades yet.</p>}
      </div>
      <h3 className="text-sm font-semibold">Activity</h3>
      <ul className="max-h-64 space-y-1 overflow-y-auto text-xs text-muted-foreground">
        {bot.log.map((l) => <li key={l.id}>{l.text}</li>)}
      </ul>
    </div>
  );
}
