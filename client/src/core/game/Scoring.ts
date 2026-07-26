import { emptyCounts, type Judgement, type JudgementCounts } from '../types';
import { multiplierOf, type ModId } from './Mods';

/**
 * Weighted scoring.
 *
 *   accPart   = 700 000 × Σw(j) / N
 *   comboPart = 300 000 × Σcombo(i) / (N(N+1)/2)
 *   score     = (accPart + comboPart) × modMultiplier
 *
 * The combo term sums the running combo after every judgement, so its maximum is the
 * triangular number N(N+1)/2. That weights *late* combo more than early combo, which is
 * what makes dropping a combo near the end hurt. Only MISS breaks the combo (BAD keeps it),
 * matching mania conventions. Mirrored by server/src/game/scoring.ts for validation.
 */
export const ACC_WEIGHT: Record<Judgement, number> = {
  perfect: 1,
  great: 0.9,
  good: 0.65,
  bad: 0.3,
  miss: 0,
};

export const ACC_PART = 700_000;
export const COMBO_PART = 300_000;

export type Rank = 'SS' | 'S' | 'A' | 'B' | 'C' | 'D';

export function rankOf(accuracy: number, miss: number): Rank {
  if (accuracy >= 0.99 && miss === 0) return 'SS';
  if (accuracy >= 0.95) return 'S';
  if (accuracy >= 0.9) return 'A';
  if (accuracy >= 0.8) return 'B';
  if (accuracy >= 0.7) return 'C';
  return 'D';
}

export const RANK_COLORS: Record<Rank, string> = {
  SS: '#ffd76a',
  S: '#ffe9a8',
  A: '#7dffb2',
  B: '#5fd4ff',
  C: '#c9a2ff',
  D: '#ff7d95',
};

export interface HitStatSample {
  /** signed error, ms (negative = early) */
  error: number;
  t: number;
  judgement: Judgement;
}

export class Scoring {
  readonly total: number;
  private readonly comboDenominator: number;
  private readonly multiplier: number;

  counts: JudgementCounts = emptyCounts();
  combo = 0;
  maxCombo = 0;
  judged = 0;
  private weightSum = 0;
  private comboSum = 0;
  /** signed timing errors for the results-screen histogram */
  samples: HitStatSample[] = [];

  constructor(totalJudgements: number, mods: readonly ModId[]) {
    this.total = Math.max(1, totalJudgements);
    this.comboDenominator = (this.total * (this.total + 1)) / 2;
    this.multiplier = multiplierOf(mods);
  }

  register(judgement: Judgement, error: number | null = null, t = 0): void {
    this.counts[judgement]++;
    this.judged++;
    this.weightSum += ACC_WEIGHT[judgement];
    if (judgement === 'miss') this.combo = 0;
    else this.combo++;
    if (this.combo > this.maxCombo) this.maxCombo = this.combo;
    this.comboSum += this.combo;
    if (error !== null) this.samples.push({ error, t, judgement });
  }

  /** Accuracy over the judgements resolved so far. */
  get accuracy(): number {
    return this.judged === 0 ? 0 : this.weightSum / this.judged;
  }

  /** Accuracy assuming everything still unjudged is a miss — what the final number will be. */
  get projectedAccuracy(): number {
    return this.weightSum / this.total;
  }

  get score(): number {
    const accPart = ACC_PART * (this.weightSum / this.total);
    const comboPart = COMBO_PART * (this.comboSum / this.comboDenominator);
    return Math.round((accPart + comboPart) * this.multiplier);
  }

  /** Best score still achievable if every remaining judgement is perfect. */
  get maxPossibleScore(): number {
    const remaining = this.total - this.judged;
    let combo = this.combo;
    let comboSum = this.comboSum;
    for (let i = 0; i < remaining; i++) comboSum += ++combo;
    const accPart = ACC_PART * ((this.weightSum + remaining) / this.total);
    const comboPart = COMBO_PART * (comboSum / this.comboDenominator);
    return Math.round((accPart + comboPart) * this.multiplier);
  }

  get rank(): Rank {
    return rankOf(this.projectedAccuracy, this.counts.miss);
  }

  get progress(): number {
    return this.judged / this.total;
  }

  /** Mean and standard deviation of the signed timing errors (unstable rate = 10σ). */
  timingStats(): { mean: number; stdDev: number; unstableRate: number } {
    if (!this.samples.length) return { mean: 0, stdDev: 0, unstableRate: 0 };
    let sum = 0;
    for (const s of this.samples) sum += s.error;
    const mean = sum / this.samples.length;
    let variance = 0;
    for (const s of this.samples) variance += (s.error - mean) ** 2;
    variance /= this.samples.length;
    const stdDev = Math.sqrt(variance);
    return {
      mean: Math.round(mean * 10) / 10,
      stdDev: Math.round(stdDev * 10) / 10,
      unstableRate: Math.round(stdDev * 100) / 10,
    };
  }
}
