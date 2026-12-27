/** Stage 0 is the opening streak (no time limit). Each later stage is a
 *  confirmation: `count` consecutive N, completed within `seconds` of the
 *  previous stage completing. */
export interface Stage { count: number; seconds: number }
export interface SeqState { stage: number; digit: number | null; run: number; deadline: number; lastEpoch: number }

export const emptySeq = (): SeqState => ({ stage: 0, digit: null, run: 0, deadline: 0, lastEpoch: 0 });

/** Feed one tick. `target` null means any digit can start a sequence. */
export function stepSequence(prev: SeqState, digit: number, epoch: number, stages: Stage[], target: number | null) {
  // A gap in the feed breaks "consecutive", so start over.
  let s = prev.lastEpoch && epoch - prev.lastEpoch > 5 ? emptySeq() : { ...prev };
  s.lastEpoch = epoch;
  const expired = s.stage > 0 && epoch > s.deadline;
  if (expired) s = { ...emptySeq(), lastEpoch: epoch };

  if (s.stage === 0) {
    s.run = digit === s.digit ? s.run + 1 : 1;
    s.digit = digit;
    if (target !== null && digit !== target) s.run = 0;
  } else {
    s.run = digit === s.digit ? s.run + 1 : 0;
  }

  let fire: number | null = null;
  if (s.run >= stages[s.stage].count) {
    s.stage += 1;
    s.run = 0;
    if (s.stage === stages.length) {
      fire = s.digit;
      s = { ...emptySeq(), lastEpoch: epoch };
    } else {
      s.deadline = epoch + stages[s.stage].seconds;
    }
  }
  return { state: s, fire, expired };
}
