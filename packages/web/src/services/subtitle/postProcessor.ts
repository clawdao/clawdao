/**
 * subtitle post-processor (v1.0.16).
 *
 * 见 `docs/plans/v1/06-multimodal-pipeline.md` §v1.0.16。
 */
export interface SubtitleSegment {
  start: number;       // ms
  end: number;         // ms
  text: string;
  speakerId?: string;  // for speaker diarization
  lang?: string;       // detected language
}

export interface SubtitleOptions {
  /** Add punctuation based on pauses (default true). */
  autoPunctuation?: boolean;
  /** Pause threshold for sentence end (ms, default 800). */
  sentencePauseMs?: number;
  /** Comma threshold (ms, default 250). */
  commaPauseMs?: number;
  /** Apply CJK font for Chinese characters (default true). */
  cjkFont?: boolean;
}

const CJK_REGEX = /[\u4e00-\u9fff]/;
const LATIN_REGEX = /[a-zA-Z]/;
const CJK_FONT = 'Noto Sans CJK SC';
const LATIN_FONT = 'Roboto';

export function processSubtitle(
  segments: SubtitleSegment[],
  options: SubtitleOptions = {},
): SubtitleSegment[] {
  const opts = { autoPunctuation: true, sentencePauseMs: 800, commaPauseMs: 250, cjkFont: true, ...options };
  const result: SubtitleSegment[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const next = segments[i + 1];
    let text = seg.text;
    if (opts.autoPunctuation && next) {
      const gap = next.start - seg.end;
      const hasSentenceEnd = text.match(/[.!?。，！？]$/);
      const hasComma = text.match(/[,;，；]$/);
      if (gap >= opts.sentencePauseMs && !hasSentenceEnd) {
        text += guessPunctuation(text, 'sentence');
      } else if (gap >= opts.commaPauseMs && !hasComma && !hasSentenceEnd) {
        text += guessPunctuation(text, 'comma');
      }
    }
    result.push({ ...seg, text });
  }
  return result;
}

function guessPunctuation(text: string, kind: 'comma' | 'sentence'): string {
  const hasCjk = CJK_REGEX.test(text);
  if (kind === 'sentence') return hasCjk ? '。' : '.';
  return hasCjk ? '，' : ',';
}

export function selectFontForText(text: string): string {
  const cjkCount = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const latinCount = (text.match(/[a-zA-Z]/g) || []).length;
  if (cjkCount > latinCount) return CJK_FONT;
  return LATIN_FONT;
}

export function groupBySpeaker(segments: SubtitleSegment[]): Record<string, SubtitleSegment[]> {
  const result: Record<string, SubtitleSegment[]> = {};
  for (const seg of segments) {
    const id = seg.speakerId || 'unknown';
    if (!result[id]) result[id] = [];
    result[id].push(seg);
  }
  return result;
}
