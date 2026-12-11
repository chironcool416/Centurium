/**
 * Auto scan → Minerva handoff (Backtest page ↔ Minerva page).
 *
 * After a scan, the Auto tab writes a handoff (market + Trade 1 contract +
 * preset name) and opens Minerva. Minerva loads the preset, switches to
 * Trade 1 with that contract and starts. When Minerva hits its take profit
 * or stop loss it marks the loop to resume and goes back to Backtest, which
 * scans again. Pressing Stop in Minerva, or "End auto loop", ends the loop.
 *
 * Kept in sessionStorage, so it only applies to this browser tab and is
 * forgotten when the tab closes. Every call is wrapped: if storage isn't
 * available the handoff simply doesn't happen.
 */

export type HandoffContract = 'evenodd' | 'overunder';

export interface MinervaHandoff {
  id: string;
  createdAt: number;
  symbol: string;
  symbolName: string;
  contract: HandoffContract;
  preset: string;
  scanNo: number;
  /** When the scan that picked this row started (rescan timer counts from here). */
  scanStartedAt: number;
  /** Win rates of the picked row, for the banner/log. */
  trainRate: number;
  testRate: number;
}

const HANDOFF_KEY = 'centurium:minerva-handoff';
const LOOP_KEY = 'centurium:minerva-auto-loop';
const RESUME_KEY = 'centurium:minerva-auto-resume';
const LAST_SCAN_KEY = 'centurium:minerva-last-scan';

/** A handoff older than this is ignored (e.g. the tab was left and reopened later). */
export const HANDOFF_MAX_AGE_MS = 3 * 60 * 1000;

function get(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}
function set(key: string, value: string): void {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // Storage unavailable — the handoff just won't happen.
  }
}
function remove(key: string): void {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Ignore.
  }
}

export function writeHandoff(h: MinervaHandoff): void {
  set(HANDOFF_KEY, JSON.stringify(h));
  set(LOOP_KEY, '1');
  set(LAST_SCAN_KEY, String(h.scanStartedAt));
}

/** The pending handoff, if there is a fresh one. */
export function readHandoff(): MinervaHandoff | null {
  const raw = get(HANDOFF_KEY);
  if (!raw) return null;
  try {
    const h = JSON.parse(raw) as MinervaHandoff;
    if (!h || typeof h.symbol !== 'string' || (h.contract !== 'evenodd' && h.contract !== 'overunder')) return null;
    if (Date.now() - h.createdAt > HANDOFF_MAX_AGE_MS) return null;
    return h;
  } catch {
    return null;
  }
}

export function clearHandoff(): void {
  remove(HANDOFF_KEY);
}

export function isLoopActive(): boolean {
  return get(LOOP_KEY) === '1';
}

/** Ends the whole Auto → Minerva cycle. */
export function endLoop(): void {
  remove(LOOP_KEY);
  remove(HANDOFF_KEY);
  remove(RESUME_KEY);
  remove(LAST_SCAN_KEY);
}

/** Minerva finished (take profit / stop loss): ask Backtest to scan again. */
export function requestResume(reason: string): void {
  set(RESUME_KEY, JSON.stringify({ reason, at: Date.now() }));
}

/**
 * Backtest: consume a pending resume request, if the loop is still on.
 * lastScanAt is when the previous scan started, so the next one can wait
 * for the "Rescan every" setting instead of scanning straight away.
 */
export function takeResume(): { reason: string; lastScanAt: number } | null {
  const raw = get(RESUME_KEY);
  remove(RESUME_KEY);
  if (!raw || !isLoopActive()) return null;
  try {
    const r = JSON.parse(raw) as { reason: string; at: number };
    if (Date.now() - r.at > HANDOFF_MAX_AGE_MS) return null;
    const last = Number(get(LAST_SCAN_KEY));
    return { reason: r.reason, lastScanAt: Number.isFinite(last) && last > 0 ? last : Date.now() };
  } catch {
    return null;
  }
}
