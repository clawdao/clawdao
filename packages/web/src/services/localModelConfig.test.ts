/**
 * Tests for localModelConfig.ts — functionsToCapabilities + existing functions
 */
import { describe, it, expect } from 'vitest';
import {
  functionsToCapabilities,
  parseLocalModelConfig,
  validateLocalModelConfig,
  getFunctionLabels,
} from './localModelConfig';

describe('functionsToCapabilities', () => {
  it('single function — videoGen maps to video-generation', () => {
    expect(functionsToCapabilities(['videoGen'])).toEqual(['video-generation']);
  });

  it('single function — asr maps to speech-recognition', () => {
    expect(functionsToCapabilities(['asr'])).toEqual(['speech-recognition']);
  });

  it('single function — tts maps to speech-synthesis', () => {
    expect(functionsToCapabilities(['tts'])).toEqual(['speech-synthesis']);
  });

  it('multi-function dedup — same capability', () => {
    const result = functionsToCapabilities(['videoGen', 'lipSync', 'videoGen']);
    expect(result).toEqual(['video-generation']);
  });

  it('multi-function dedup — same capability via soundTts + soundClone', () => {
    const result = functionsToCapabilities(['soundTts', 'soundClone']);
    expect(result).toEqual(['speech-synthesis']);
  });

  it('multi-function different capabilities', () => {
    const result = functionsToCapabilities(['asr', 'llm', 'imageGen']);
    expect(result).toContain('speech-recognition');
    expect(result).toContain('text-generation');
    expect(result).toContain('image-generation');
    expect(result).toHaveLength(3);
  });

  it('unknown function returns empty array', () => {
    expect(functionsToCapabilities(['unknownThing'])).toEqual([]);
  });

  it('empty input returns empty array', () => {
    expect(functionsToCapabilities([])).toEqual([]);
  });

  it('videoGen does NOT collapse to vision', () => {
    const result = functionsToCapabilities(['videoGen']);
    expect(result).not.toContain('image-understanding');
    expect(result).toEqual(['video-generation']);
  });
});

describe('parseLocalModelConfig', () => {
  it('parses valid config', () => {
    const raw = JSON.stringify({
      name: 'test-model',
      version: '1.0.0',
      title: 'Test Model',
      description: 'A test',
      platformName: 'osx',
      platformArch: 'arm64',
      entry: '__EasyServer__',
      functions: ['llm'],
    });
    const result = parseLocalModelConfig(raw);
    expect(result.success).toBe(true);
    expect(result.config?.name).toBe('test-model');
  });

  it('fails on invalid JSON', () => {
    const result = parseLocalModelConfig('not json');
    expect(result.success).toBe(false);
    expect(result.error).toBeTruthy();
  });
});

describe('getFunctionLabels', () => {
  it('returns labels for known functions', () => {
    const labels = getFunctionLabels(['videoGen', 'asr']);
    expect(labels).toContain('视频生成');
    expect(labels).toContain('语音识别');
  });

  it('returns raw value for unknown function', () => {
    const labels = getFunctionLabels(['unknownFunc']);
    expect(labels).toEqual(['unknownFunc']);
  });
});
