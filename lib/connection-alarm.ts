'use client';

/**
 * Connection alarm: a loud repeating beep (WebAudio, no audio file needed)
 * for when a bot stops because the connection dropped or Deriv stopped
 * answering. It repeats every few seconds until the user presses Silence,
 * and stops sounding on its own after a couple of minutes (the banner stays).
 *
 * Browsers only allow sound after the user has interacted with the page, so
 * the first click/tap/key press "unlocks" a shared AudioContext. Pressing
 * Start counts, so a normal run can always sound the alarm. If the page has
 * never been touched, the beep is skipped and only the banner shows.
 */

export interface AlarmState {
  active: boolean;
  /** Still beeping (false once it gave up after the time limit). */
  sounding: boolean;
  message: string;
  at: number;
}

export const ALARM_REPEAT_MS = 4000;
export const ALARM_MAX_MS = 2 * 60 * 1000;

const IDLE: AlarmState = { active: false, sounding: false, message: '', at: 0 };
let state: AlarmState = IDLE;
const listeners = new Set<() => void>();
let repeatTimer: ReturnType<typeof setInterval> | null = null;
let capTimer: ReturnType<typeof setTimeout> | null = null;
let ctx: AudioContext | null = null;

function emit(next: AlarmState) {
  state = next;
  listeners.forEach((l) => l());
}

export function subscribeAlarm(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getAlarmState(): AlarmState {
  return state;
}

export function getIdleAlarmState(): AlarmState {
  return IDLE;
}

function getCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    if (!ctx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return null;
      ctx = new Ctx();
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    return ctx;
  } catch {
    return null;
  }
}

// Unlock audio on the first interaction with the page.
if (typeof window !== 'undefined') {
  const unlock = () => {
    getCtx();
    window.removeEventListener('pointerdown', unlock, true);
    window.removeEventListener('keydown', unlock, true);
  };
  window.addEventListener('pointerdown', unlock, true);
  window.addEventListener('keydown', unlock, true);
}

/** One burst: three sharp alternating tones. */
function beep() {
  const c = getCtx();
  if (!c || c.state !== 'running') return;
  try {
    const now = c.currentTime;
    [988, 740, 988].forEach((freq, i) => {
      const t = now + i * 0.22;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = 'square';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.35, t + 0.02);
      gain.gain.setValueAtTime(0.35, t + 0.16);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
      osc.connect(gain);
      gain.connect(c.destination);
      osc.start(t);
      osc.stop(t + 0.21);
    });
  } catch {
    // Non-fatal: the banner still shows.
  }
}

function clearTimers() {
  if (repeatTimer) clearInterval(repeatTimer);
  if (capTimer) clearTimeout(capTimer);
  repeatTimer = null;
  capTimer = null;
}

/** Sound the alarm (or restart it with a new message). */
export function startAlarm(message: string): void {
  clearTimers();
  emit({ active: true, sounding: true, message, at: Date.now() });
  beep();
  repeatTimer = setInterval(beep, ALARM_REPEAT_MS);
  capTimer = setTimeout(() => {
    clearTimers();
    if (state.active) emit({ ...state, sounding: false });
  }, ALARM_MAX_MS);
}

/** Stop the beeping and hide the banner. */
export function silenceAlarm(): void {
  clearTimers();
  if (state.active) emit(IDLE);
}
