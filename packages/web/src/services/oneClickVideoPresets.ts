export type OneClickVideoMode = 'talkingHead' | 'mixedCut' | 'referenceRemix' | 'productSeed';
export type OneClickDurationTarget = '30s' | '60s' | '90s' | 'custom';
export type OneClickAspectRatio = '9:16' | '16:9' | '1:1';
export type OneClickSubtitleStyle = 'clean' | 'keyword' | 'largeText';
export type OneClickBgmStyle = 'none' | 'bright' | 'tech' | 'emotional' | 'custom';
export type OneClickCheckpoint = 'script' | 'audio' | 'video' | 'publish';

export interface OneClickVideoOptions {
  mode: OneClickVideoMode;
  durationTarget: OneClickDurationTarget;
  customDurationSeconds?: number;
  aspectRatio: OneClickAspectRatio;
  subtitleStyle: OneClickSubtitleStyle;
  bgmStyle: OneClickBgmStyle;
  bgmPath?: string;
  checkpoints: OneClickCheckpoint[];
}

export const DEFAULT_ONE_CLICK_VIDEO_OPTIONS: OneClickVideoOptions = {
  mode: 'talkingHead',
  durationTarget: '60s',
  aspectRatio: '9:16',
  subtitleStyle: 'clean',
  bgmStyle: 'none',
  checkpoints: ['script', 'publish'],
};

export const VIDEO_MODE_OPTIONS: Array<{ key: OneClickVideoMode; label: string; desc: string }> = [
  { key: 'talkingHead', label: '口播讲解', desc: '数字人/形象 + 配音，适合知识讲解' },
  { key: 'mixedCut', label: '图文混剪', desc: '素材、字幕、BGM 组合成短视频' },
  { key: 'referenceRemix', label: '资料复刻', desc: '参考 URL 内容，重写成新脚本' },
  { key: 'productSeed', label: '带货种草', desc: '突出痛点、卖点和行动引导' },
];

export const DURATION_OPTIONS: Array<{ key: OneClickDurationTarget; label: string }> = [
  { key: '30s', label: '30 秒' },
  { key: '60s', label: '60 秒' },
  { key: '90s', label: '90 秒' },
  { key: 'custom', label: '自定义' },
];

export const ASPECT_RATIO_OPTIONS: Array<{ key: OneClickAspectRatio; label: string }> = [
  { key: '9:16', label: '竖屏 9:16' },
  { key: '16:9', label: '横屏 16:9' },
  { key: '1:1', label: '方形 1:1' },
];

export const SUBTITLE_STYLE_OPTIONS: Array<{ key: OneClickSubtitleStyle; label: string }> = [
  { key: 'clean', label: '清爽' },
  { key: 'keyword', label: '强调关键词' },
  { key: 'largeText', label: '大字短句' },
];

export const BGM_STYLE_OPTIONS: Array<{ key: OneClickBgmStyle; label: string }> = [
  { key: 'none', label: '无 BGM' },
  { key: 'bright', label: '轻快' },
  { key: 'tech', label: '科技' },
  { key: 'emotional', label: '情绪' },
  { key: 'custom', label: '自定义' },
];

export const CHECKPOINT_OPTIONS: Array<{ key: OneClickCheckpoint; label: string }> = [
  { key: 'script', label: '文案后确认' },
  { key: 'audio', label: '配音后确认' },
  { key: 'video', label: '视频生成后确认' },
  { key: 'publish', label: '发布前确认' },
];
