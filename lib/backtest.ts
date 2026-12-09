import { getLastDigit } from '@/lib/digit-stats';

/**
 * Pure backtest engine. Given real past ticks, it replays a streak rule
 * ("after N of the same in a row, bet opposite/same") and a staking plan,
 * and reports how the rule would have done after Deriv's payout.
 *
 * Each tick is sorted into side A or side B for the chosen contract:
 *   evenodd  — A = even last digit, B = odd last digit
 *   overunder — A = high half (Over 4 wins: digit 5-9), B = low half (Under 5 wins: digit 0-4)
 *   risefall  — A = price rose vs the previous tick, B = it fell (an unchanged
 *               tick is neither: it breaks the streak and loses both sides)
 *
 * A trade placed after signal tick i settles the way Deriv settles a 1-tick
 * contract bought right after that tick: digit contracts on tick i+1, and
 * Rise/Fall on tick i+2 vs its entry spot, tick i+1.
 *
 * Saved history can have gaps (days when nothing was downloaded). A streak
 * never runs across a gap, and a signal whose result would land after a gap
 * is skipped.
 */

export type BacktestContract = 'evenodd' | 'overunder' | 'risefall';
export type BacktestDirection = 'opposite' | 'same';
export type StakeMode = 'flat' | 'martingale';
export type Side = 'A' | 'B';

export const CONTRACT_LABELS: Record<BacktestContract, { name: string; A: string; B: string }> = {
  evenodd: { name: 'Even / Odd', A: 'Even', B: 'Odd' },
  overunder: { name: 'Over 4 / Under 5', A: 'Over 4', B: 'Under 5' },
  risefall: { name: 'Rise / Fall', A: 'Rise', B: 'Fall' },
};

/** Words used to describe a streak of each side (e.g. "7 odd"). */
export const STREAK_WORDS: Record<BacktestContract, { A: string; B: string }> = {
  evenodd: { A: 'even', B: 'odd' },
  overunder: { A: 'high (5-9)', B: 'low (0-4)' },
  risefall: { A: 'rises', B: 'falls' },
};

export const MIN_STAKE = 0.35;
export const MIN_SIGNALS_FOR_VERDICT = 100;

export interface BacktestSettings {
  contract: BacktestContract;
  direction: BacktestDirection;
  streakLength: number;
  /** Keep betting on every extra tick while the streak carries on. */
  continueWhileStreak: boolean;
  stakeMode: StakeMode;
  baseStake: number;
  multiplier: number;
  /** Martingale resets to the base stake after this many losses in a row (0 = never). */
  maxSteps: number;
  startBalance: number;
  /** Profit on a win as a % of the stake, e.g. 95.4. */
  payoutPct: number;
}

export interface BacktestTrade {
  n: number;
  time: number;
  streak: number;
  streakSide: Side;
  bet: Side;
  outcomeDigit: number | null;
  win: boolean;
  stake: number;
  profit: number;
  balance: number;
}

export interface BacktestResult {
  contract: BacktestContract;
  ticks: number;
  fromTime: number;
  toTime: number;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  breakEven: number;
  /** How many standard errors the win rate sits above (+) or below (-) break-even. */
  z: number;
  verdict: 'edge' | 'no-edge' | 'losing' | 'too-few';
  netProfit: number;
  finalBalance: number;
  lowestBalance: number;
  longestLossRun: number;
  biggestStake: number;
  bustedAtTrade: number | null;
  /** Balance after each trade, starting with the start balance (downsampled for the chart). */
  curve: number[];
  /** Most recent trades, newest first. */
  recent: BacktestTrade[];
}

const MAX_RECENT = 60;
const MAX_CURVE_POINTS = 400;

/** Side of tick i for a contract (null = an unchanged tick for Rise/Fall). */
export function classifySide(contract: BacktestContract, prices: number[], i: number, pipSize: number): Side | null {
  if (contract === 'risefall') {
    if (i === 0) return null;
    const diff = Number((prices[i] - prices[i - 1]).toFixed(pipSize));
    if (diff > 0) return 'A';
    if (diff < 0) return 'B';
    return null;
  }
  const d = getLastDigit(prices[i], pipSize);
  if (contract === 'evenodd') return d % 2 === 0 ? 'A' : 'B';
  return d >= 5 ? 'A' : 'B';
}

function downsample(values: number[], max: number): number[] {
  if (values.length <= max) return values;
  const out: number[] = [];
  const step = (values.length - 1) / (max - 1);
  for (let i = 0; i < max; i++) out.push(values[Math.round(i * step)]);
  return out;
}

/** Seconds between two ticks that count as missing data rather than the next tick. */
export const GAP_SECONDS = 30;

/** True if there is missing data between tick i-1 and tick i. */
export function gapBefore(times: number[], i: number): boolean {
  return i > 0 && times.length > i && times[i] - times[i - 1] > GAP_SECONDS;
}

/** True if any gap falls between tick `from` (exclusive) and tick `to` (inclusive). */
export function gapBetween(times: number[], from: number, to: number): boolean {
  for (let j = from + 1; j <= to; j++) if (gapBefore(times, j)) return true;
  return false;
}

/** Index of the tick that decides a trade placed after signal tick i. */
export function outcomeIndex(contract: BacktestContract, i: number): number {
  return contract === 'risefall' ? i + 2 : i + 1;
}

const round2 = (x: number) => Math.round(x * 100) / 100;

export function runBacktest(
  prices: number[],
  times: number[],
  pipSize: number,
  s: BacktestSettings
): BacktestResult {
  const payout = Math.max(0, s.payoutPct) / 100;
  const breakEven = 1 / (1 + payout);
  const L = Math.max(1, Math.floor(s.streakLength));
  const base = Math.max(MIN_STAKE, s.baseStake);
  const mult = Math.max(1, s.multiplier);

  let balance = s.startBalance;
  let lowest = balance;
  let stake = base;
  let lossRun = 0;
  let longestLossRun = 0;
  let biggestStake = 0;
  let wins = 0;
  let losses = 0;
  let busted: number | null = null;
  const curve: number[] = [balance];
  const recent: BacktestTrade[] = [];

  let runSide: Side | null = null;
  let runLen = 0;

  for (let i = 0; outcomeIndex(s.contract, i) < prices.length; i++) {
    const gap = gapBefore(times, i);
    if (gap) {
      runSide = null;
      runLen = 0;
    }
    // Rise/Fall compares with the previous tick, which is meaningless across a gap.
    const side = gap && s.contract === 'risefall' ? null : classifySide(s.contract, prices, i, pipSize);
    if (side === null) {
      runSide = null;
      runLen = 0;
      continue;
    }
    if (side === runSide) runLen++;
    else {
      runSide = side;
      runLen = 1;
    }

    const signal = s.continueWhileStreak ? runLen >= L : runLen === L;
    if (!signal) continue;
    if (gapBetween(times, i, outcomeIndex(s.contract, i))) continue;

    if (balance < MIN_STAKE) {
      busted ??= wins + losses;
      break;
    }

    const bet: Side = s.direction === 'same' ? side : side === 'A' ? 'B' : 'A';
    const at = outcomeIndex(s.contract, i);
    const outcome = classifySide(s.contract, prices, at, pipSize);
    const win = outcome === bet;
    const thisStake = round2(Math.min(stake, balance));
    const profit = win ? round2(thisStake * payout) : -thisStake;
    balance = round2(balance + profit);
    biggestStake = Math.max(biggestStake, thisStake);

    if (win) {
      wins++;
      lossRun = 0;
      stake = base;
    } else {
      losses++;
      lossRun++;
      longestLossRun = Math.max(longestLossRun, lossRun);
      if (s.stakeMode === 'martingale') {
        stake = s.maxSteps > 0 && lossRun >= s.maxSteps ? base : round2(stake * mult);
      }
    }

    lowest = Math.min(lowest, balance);
    curve.push(balance);
    recent.unshift({
      n: wins + losses,
      time: times[at] ?? 0,
      streak: runLen,
      streakSide: side,
      bet,
      outcomeDigit: s.contract === 'risefall' ? null : getLastDigit(prices[at], pipSize),
      win,
      stake: thisStake,
      profit,
      balance,
    });
    if (recent.length > MAX_RECENT) recent.pop();

    if (balance < MIN_STAKE) {
      busted = wins + losses;
      break;
    }
  }

  const trades = wins + losses;
  const winRate = trades ? wins / trades : 0;
  const z = trades ? (wins - trades * breakEven) / Math.sqrt(trades * breakEven * (1 - breakEven)) : 0;
  const verdict: BacktestResult['verdict'] =
    trades < MIN_SIGNALS_FOR_VERDICT ? 'too-few' : z >= 2 ? 'edge' : z <= -2 ? 'losing' : 'no-edge';

  return {
    contract: s.contract,
    ticks: prices.length,
    fromTime: times[0] ?? 0,
    toTime: times[times.length - 1] ?? 0,
    trades,
    wins,
    losses,
    winRate,
    breakEven,
    z,
    verdict,
    netProfit: round2(balance - s.startBalance),
    finalBalance: balance,
    lowestBalance: lowest,
    longestLossRun,
    biggestStake,
    bustedAtTrade: busted,
    curve: downsample(curve, MAX_CURVE_POINTS),
    recent,
  };
}
