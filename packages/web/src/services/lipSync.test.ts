import { describe, it, expect } from 'vitest';
import { textToViseme, smoothVisemes, analyzeAudio, type VisemeWeights } from './lipSync';

describe('lipSync', () => {
  describe('textToViseme', () => {
    it('should return silence for empty text', () => {
      const result = textToViseme('');
      expect(result.sil).toBe(1);
    });

    it('should map vowels to open mouth', () => {
      const result = textToViseme('apple');
      expect(result.aa).toBeGreaterThan(0);
    });

    it('should map "o" to rounded mouth', () => {
      const result = textToViseme('orange');
      expect(result.oo).toBeGreaterThan(0);
    });

    it('should map "f" to teeth visible', () => {
      const result = textToViseme('fish');
      expect(result.ff).toBeGreaterThan(0);
    });
  });

  describe('smoothVisemes', () => {
    it('should smooth viseme transitions', () => {
      // Need more elements than windowSize for smoothing to apply
      const visemes: VisemeWeights[] = [
        { sil: 1, aa: 0, ee: 0, oo: 0, ff: 0, th: 0 },
        { sil: 0, aa: 1, ee: 0, oo: 0, ff: 0, th: 0 },
        { sil: 0, aa: 0, ee: 1, oo: 0, ff: 0, th: 0 },
        { sil: 0, aa: 0, ee: 0, oo: 1, ff: 0, th: 0 },
        { sil: 0, aa: 0, ee: 0, oo: 0, ff: 1, th: 0 },
      ];
      const result = smoothVisemes(visemes, 3);
      expect(result).toHaveLength(5);
      // Middle element should be averaged
      expect(result[2].sil).toBeCloseTo(0, 1);
      expect(result[2].ee).toBeCloseTo(0.333, 2);
    });

    it('should return short arrays unchanged', () => {
      const visemes: VisemeWeights[] = [
        { sil: 1, aa: 0, ee: 0, oo: 0, ff: 0, th: 0 },
      ];
      const result = smoothVisemes(visemes, 3);
      expect(result).toEqual(visemes);
    });
  });

  describe('analyzeAudio', () => {
    it('should generate viseme timeline from audio buffer', () => {
      // Mock AudioBuffer for jsdom environment
      const sampleRate = 44100;
      const samples = 44100; // 1 second
      const data = new Float32Array(samples);
      for (let i = 0; i < data.length; i++) {
        data[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.5;
      }
      const buffer = {
        sampleRate,
        numberOfChannels: 1,
        length: samples,
        duration: 1,
        getChannelData: () => data,
      } as unknown as AudioBuffer;

      const result = analyzeAudio(buffer, 100);
      expect(result.length).toBeGreaterThan(0);
      expect(result[0]).toHaveProperty('time');
      expect(result[0]).toHaveProperty('viseme');
    });
  });
});
