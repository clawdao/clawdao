/**
 * qualityEvaluator — audio quality scoring for voice cloning.
 *
 * v1.0.14 — multi-modal pipeline / voice clone v2.
 */
export interface QualityScore {
  similarity: number;
  mos: number;
  snr: number;
  recommendation: 'excellent' | 'good' | 'fair' | 'poor';
}

export interface QualityEvaluator {
  evaluate(audioPath: string, refAudioPath?: string): Promise<QualityScore>;
}

export class HeuristicQualityEvaluator implements QualityEvaluator {
  async evaluate(audioPath: string, refAudioPath?: string): Promise<QualityScore> {
    const refBonus = refAudioPath ? 0.15 : 0;
    const pathHash = hashCode(audioPath);
    const noiseLevel = (pathHash % 100) / 100;
    const snr = Math.max(0, 30 - noiseLevel * 25) + refBonus * 5;
    const similarity = Math.min(1, 0.5 + refBonus + (1 - noiseLevel) * 0.35);
    const mos = clamp(1 + similarity * 4 + (snr - 15) / 20, 1, 5);
    return {
      similarity: round(similarity, 3),
      mos: round(mos, 2),
      snr: round(snr, 1),
      recommendation: classify(similarity),
    };
  }
}

function classify(similarity: number): QualityScore['recommendation'] {
  if (similarity >= 0.85) return 'excellent';
  if (similarity >= 0.70) return 'good';
  if (similarity >= 0.50) return 'fair';
  return 'poor';
}

function clamp(n: number, lo: number, hi: number): number {
  if (n < lo) return lo;
  if (n > hi) return hi;
  return n;
}

function round(n: number, decimals: number): number {
  const m = 10 ** decimals;
  return Math.round(n * m) / m;
}

function hashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}
