/**
 * Built-in video templates (v1.0.16).
 *
 * 见 `docs/plans/v1/06-multimodal-pipeline.md` §v1.0.16。
 */
export type TemplateStepKind = 'cut' | 'transition' | 'music' | 'subtitle' | 'logo' | 'voiceover';

export interface TemplateStep {
  id: string;
  kind: TemplateStepKind;
  params: Record<string, unknown>;
}

export interface VideoTemplate {
  id: string;
  name: string;
  description: string;
  /** Total expected duration in ms. */
  totalDurationMs: number;
  steps: TemplateStep[];
}

export const BUILTIN_TEMPLATES: VideoTemplate[] = [
  {
    id: 'knowledge-share',
    name: '知识分享',
    description: '10 分钟长视频，章节标题 + 关键帧',
    totalDurationMs: 10 * 60 * 1000,
    steps: [
      { id: 'intro', kind: 'logo', params: { durationMs: 3000 } },
      { id: 'chapter-1', kind: 'subtitle', params: { title: '第一章', position: 'top' } },
      { id: 'main-1', kind: 'cut', params: { source: 'main' } },
      { id: 'outro', kind: 'music', params: { track: 'outro.mp3' } },
    ],
  },
  {
    id: 'livestream-clip',
    name: '直播切片',
    description: '自动检测精彩片段，3~5 个 30s 切片',
    totalDurationMs: 5 * 30 * 1000,
    steps: [
      { id: 'detect-highlights', kind: 'cut', params: { mode: 'auto-detect', count: 5, durationMs: 30 * 1000 } },
      { id: 'transition', kind: 'transition', params: { type: 'fade', durationMs: 500 } },
      { id: 'subtitle-overlay', kind: 'subtitle', params: { position: 'bottom' } },
    ],
  },
  {
    id: 'vlog',
    name: 'Vlog',
    description: '旅行 / 美食场景，背景音乐 + 转场',
    totalDurationMs: 3 * 60 * 1000,
    steps: [
      { id: 'b-roll', kind: 'cut', params: { source: 'b-roll' } },
      { id: 'bgm', kind: 'music', params: { track: 'ambient.mp3', volume: 0.3 } },
      { id: 'transitions', kind: 'transition', params: { type: 'cross-dissolve' } },
    ],
  },
  {
    id: 'tutorial',
    name: '教程',
    description: '屏幕录制 + 字幕 + 重点标注',
    totalDurationMs: 5 * 60 * 1000,
    steps: [
      { id: 'screen-rec', kind: 'cut', params: { source: 'screen' } },
      { id: 'subtitles', kind: 'subtitle', params: { mode: 'smart', font: 'Noto Sans CJK SC' } },
      { id: 'annotations', kind: 'logo', params: { type: 'highlight-box' } },
    ],
  },
];

export function getTemplateById(id: string): VideoTemplate | undefined {
  return BUILTIN_TEMPLATES.find((t) => t.id === id);
}
