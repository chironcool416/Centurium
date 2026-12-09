import {
  classifySide,
  outcomeIndex,
  gapBefore,
  CONTRACT_LABELS,
  STREAK_WORDS,
  type BacktestContract,
  type BacktestDirection,
  type Side,
} from '@/lib/backtest';

/**
 * Auto scan for the Backtest page. Tests every combination of
 * market × contract × streak length × direction on real past ticks, with a
 * double check so a lucky result isn't mistaken for an edge:
 *
 *  1. Older ticks (the "training" part) are used to rank every combination.
 *     Because many combinations are tested, the bar is raised to match
 *     (a Bonferroni correction: one-sided 5% split across all of them).
 *  2. The newest ticks are held back and only used to re-check the
 *     combinations that cleared step 1. A combination passes only if it
 *     also beats break-even on those unseen ticks.
 *
 * If nothing passes, the bot does not trade.
 */

export interface MarketData {
  symbol: string;
  name: string;
  pipSize: number;
  prices: number[];
  /** Epoch of each tick; used to find gaps in saved history. */
  times: number[];
}

export interface AutoScanOptions {
  contracts: BacktestContract[];
  streakMin: number;
  streakMax: number;
  directions: BacktestDirection[];
  /** Share of the newest ticks held back for the re-check, e.g. 0.3. */
  holdout: number;
  /** Profit on a win as a % of the stake, e.g. 95.4. */
  payoutPct: number;
}

export interface SampleStats {
  trades: number;
  wins: number;
  winRate: number;
  /** Standard errors above (+) or below (-) break-even. */
  z: number;
}

export interface ComboResult {
  id: string;
  symbol: string;
  symbolName: string;
  pipSize: number;
  contract: BacktestContract;
  streak: number;
  direction: BacktestDirection;
  train: SampleStats;
  test: SampleStats;
  passes: boolean;
  /** Why it failed (empty when it passes). */
  failReason: string;
}

export interface AutoScanResult {
  combos: number;
  breakEven: number;
  trainBar: number;
  testBar: number;
  /** Every combination, best training result first. */
  ranked: ComboResult[];
  /** Combinations that passed both checks, best re-check first. */
  passed: ComboResult[];
}

export const MIN_TRAIN_TRADES = 100;
export const MIN_TEST_TRADES = 50;
/** One-sided 5% bar for the re-check on unseen ticks. */
export const TEST_Z_BAR = 1.645;
const FAMILY_ALPHA = 0.05;

/** Inverse of the standard normal CDF (Acklam's approximation). */
function normInv(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - lo) return -normInv(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/** z needed on the older ticks when `combos` combinations are tested at once. */
export function trainZBar(combos: number): number {
  return -normInv(FAMILY_ALPHA / Math.max(1, combos));
}

function stats(trades: number, wins: number, breakEven: number): SampleStats {
  const winRate = trades ? wins / trades : 0;
  const z = trades ? (wins - trades * breakEven) / Math.sqrt(trades * breakEven * (1 - breakEven)) : 0;
  return { trades, wins, winRate, z };
}

/**
 * Count signals and wins for one rule over pre-classified ticks. A signal is
 * the moment a run of the same side reaches exactly `L`; the bet is placed on
 * the next contract, as the live bot does.
 */
function countRule(
  sides: (Side | null)[],
  gaps: boolean[],
  contract: BacktestContract,
  L: number,
  direction: BacktestDirection
): { trades: number; wins: number } {
  let trades = 0;
  let wins = 0;
  let runSide: Side | null = null;
  let runLen = 0;
  for (let i = 0; outcomeIndex(contract, i) < sides.length; i++) {
    if (gaps[i]) {
      runSide = null;
      runLen = 0;
    }
    const side = sides[i];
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
    if (runLen !== L) continue;
    const at = outcomeIndex(contract, i);
    let crossesGap = false;
    for (let j = i + 1; j <= at; j++) if (gaps[j]) crossesGap = true;
    if (crossesGap) continue;
    const bet: Side = direction === 'same' ? side : side === 'A' ? 'B' : 'A';
    trades++;
    if (sides[outcomeIndex(contract, i)] === bet) wins++;
  }
  return { trades, wins };
}

function classifyAll(contract: BacktestContract, prices: number[], gaps: boolean[], pipSize: number): (Side | null)[] {
  const out: (Side | null)[] = new Array(prices.length);
  for (let i = 0; i < prices.length; i++) {
    // Rise/Fall compares with the previous tick, which is meaningless across a gap.
    out[i] = gaps[i] && contract === 'risefall' ? null : classifySide(contract, prices, i, pipSize);
  }
  return out;
}

function findGaps(times: number[]): boolean[] {
  const out: boolean[] = new Array(times.length);
  for (let i = 0; i < times.length; i++) out[i] = gapBefore(times, i);
  return out;
}

export function countCombos(markets: number, o: AutoScanOptions): number {
  const streaks = Math.max(0, Math.floor(o.streakMax) - Math.floor(o.streakMin) + 1);
  return markets * o.contracts.length * streaks * o.directions.length;
}

export function runAutoScan(markets: MarketData[], o: AutoScanOptions): AutoScanResult {
  const payout = Math.max(0, o.payoutPct) / 100;
  const breakEven = 1 / (1 + payout);
  const combos = countCombos(markets.length, o);
  const trainBar = trainZBar(combos);
  const holdout = Math.min(0.6, Math.max(0.1, o.holdout));
  const ranked: ComboResult[] = [];

  for (const m of markets) {
    const split = Math.floor(m.prices.length * (1 - holdout));
    const trainPrices = m.prices.slice(0, split);
    const testPrices = m.prices.slice(split);
    const trainGaps = findGaps(m.times.slice(0, split));
    const testGaps = findGaps(m.times.slice(split));
    for (const contract of o.contracts) {
      const trainSides = classifyAll(contract, trainPrices, trainGaps, m.pipSize);
      const testSides = classifyAll(contract, testPrices, testGaps, m.pipSize);
      for (let L = Math.floor(o.streakMin); L <= Math.floor(o.streakMax); L++) {
        for (const direction of o.directions) {
          const tr = countRule(trainSides, trainGaps, contract, L, direction);
          const te = countRule(testSides, testGaps, contract, L, direction);
          const train = stats(tr.trades, tr.wins, breakEven);
          const test = stats(te.trades, te.wins, breakEven);
          let failReason = '';
          if (train.trades < MIN_TRAIN_TRADES) failReason = 'Too few signals';
          else if (train.z < trainBar) failReason = 'Not strong enough on older ticks';
          else if (test.trades < MIN_TEST_TRADES) failReason = 'Too few signals to re-check';
          else if (test.z < TEST_Z_BAR) failReason = 'Failed the re-check';
          ranked.push({
            id: `${m.symbol}:${contract}:${L}:${direction}`,
            symbol: m.symbol,
            symbolName: m.name,
            pipSize: m.pipSize,
            contract,
            streak: L,
            direction,
            train,
            test,
            passes: failReason === '',
            failReason,
          });
        }
      }
    }
  }

  ranked.sort((a, b) => b.train.z - a.train.z);
  const passed = ranked.filter((r) => r.passes).sort((a, b) => b.test.z - a.test.z);
  return { combos, breakEven, trainBar, testBar: TEST_Z_BAR, ranked, passed };
}

/** Side the rule bets on after a run of `runSide`. */
export function betSide(direction: BacktestDirection, runSide: Side): Side {
  return direction === 'same' ? runSide : runSide === 'A' ? 'B' : 'A';
}

/** Plain-English description, e.g. "after 5 odd, bet Even". */
export function describeCombo(c: Pick<ComboResult, 'contract' | 'streak' | 'direction'>): string {
  const words = STREAK_WORDS[c.contract];
  const labels = CONTRACT_LABELS[c.contract];
  if (c.direction === 'opposite') {
    return `after ${c.streak} ${words.A} bet ${labels.B}, after ${c.streak} ${words.B} bet ${labels.A}`;
  }
  return `after ${c.streak} ${words.A} bet ${labels.A}, after ${c.streak} ${words.B} bet ${labels.B}`;
}

/** Deriv contract parameters for betting `side` on `contract`. */
export function contractParams(contract: BacktestContract, side: Side): { contract_type: string; barrier?: string } {
  if (contract === 'evenodd') return { contract_type: side === 'A' ? 'DIGITEVEN' : 'DIGITODD' };
  if (contract === 'overunder') return side === 'A' ? { contract_type: 'DIGITOVER', barrier: '4' } : { contract_type: 'DIGITUNDER', barrier: '5' };
  return { contract_type: side === 'A' ? 'CALL' : 'PUT' };
}
