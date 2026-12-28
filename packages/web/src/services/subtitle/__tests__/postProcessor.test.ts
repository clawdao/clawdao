import { describe, it, expect } from 'vitest';
import { processSubtitle, selectFontForText, groupBySpeaker, type SubtitleSegment } from '../postProcessor';

const baseSegments: SubtitleSegment[] = [
  { start: 0, end: 1000, text: 'hello world' },
  { start: 2000, end: 3000, text: 'how are you' },
];

describe('processSubtitle', () => {
  it('adds a period after a long pause (English)', () => {
    const out = processSubtitle(baseSegments);
    expect(out[0].text).toMatch(/[.]$/);
  });

  it('adds a 。 after a long pause (Chinese)', () => {
    const segs: SubtitleSegment[] = [
      { start: 0, end: 1000, text: '你好' },
      { start: 3000, end: 4000, text: '世界' },
    ];
    const out = processSubtitle(segs);
    expect(out[0].text).toMatch(/[。]$/);
  });

  it('does not add punctuation if already present', () => {
    const segs: SubtitleSegment[] = [
      { start: 0, end: 1000, text: 'hello.' },
      { start: 5000, end: 6000, text: 'world' },
    ];
    const out = processSubtitle(segs);
    expect(out[0].text).toBe('hello.');
  });

  it('adds comma for short pause', () => {
    const segs: SubtitleSegment[] = [
      { start: 0, end: 1000, text: 'first' },
      { start: 1300, end: 2000, text: 'second' },
    ];
    const out = processSubtitle(segs);
    expect(out[0].text).toMatch(/[,]$/);
  });

  it('preserves speakerId', () => {
    const segs: SubtitleSegment[] = [{ start: 0, end: 1000, text: 'hi', speakerId: 'A' }];
    const out = processSubtitle(segs);
    expect(out[0].speakerId).toBe('A');
  });
});

describe('selectFontForText', () => {
  it('uses CJK font for Chinese-heavy text', () => {
    expect(selectFontForText('你好世界')).toBe('Noto Sans CJK SC');
  });
  it('uses Latin font for English-heavy text', () => {
    expect(selectFontForText('Hello World')).toBe('Roboto');
  });
  it('uses CJK font for ties', () => {
    expect(selectFontForText('hi 你好你好')).toBe('Noto Sans CJK SC');
  });
});

describe('groupBySpeaker', () => {
  it('groups by speakerId', () => {
    const segs: SubtitleSegment[] = [
      { start: 0, end: 1000, text: 'A1', speakerId: 'A' },
      { start: 1000, end: 2000, text: 'B1', speakerId: 'B' },
      { start: 2000, end: 3000, text: 'A2', speakerId: 'A' },
    ];
    const out = groupBySpeaker(segs);
    expect(out['A'].length).toBe(2);
    expect(out['B'].length).toBe(1);
  });

  it('uses "unknown" for segments without speakerId', () => {
    const segs: SubtitleSegment[] = [{ start: 0, end: 1000, text: 'x' }];
    const out = groupBySpeaker(segs);
    expect(out['unknown']).toBeDefined();
  });
});
