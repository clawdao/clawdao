import { localStore } from './store';
import type { PlatformId } from './distribution/types';
import type { OneClickVideoOptions } from './oneClickVideoPresets';

/**
 * Video Pipeline — 视频流水线跨阶段状态管理器。
 *
 * 历史命名：曾叫 aigcWorkflowHandoff（v1.x 时期），2.13 重命名后改为 videoPipeline，
 * 突出"把 source → transcript → script → audio → avatar → autoEdit → publish
 * 各阶段的产物在面板间共享"这一职责。
 *
 * 设计原则：
 * - 状态按 stage key 聚合（`transcript`, `script`, `audio`, ...），不是按 panel
 * - 任何 VideoPanel 子组件都可以 `subscribe` 并读取最新状态
 * - `localStore` 持久化（key = `video_pipeline_v1`），保证 App 重启不丢
 */
export interface VideoPipelineSegment {
  start: number;
  end: number;
  text: string;
}

export interface VideoPipelineState {
  source?: {
    type: 'localFile' | 'url';
    path?: string;
    url?: string;
    name?: string;
    contentType?: string;
  };
  transcript?: {
    text: string;
    segments?: VideoPipelineSegment[];
    source?: 'asr' | 'url' | 'user';
  };
  script?: {
    text: string;
    source?: 'asr' | 'llm' | 'user' | 'skill';
  };
  audio?: {
    path?: string;
    voiceEntryId?: string;
    name?: string;
    source?: 'upload' | 'tts' | 'clone' | 'library';
  };
  avatar?: {
    path?: string;
    assetId?: string;
    name?: string;
    /** 形象来源：image=图片形象，videoTemplate=视频形象 */
    source?: 'image' | 'videoTemplate' | 'upload' | 'preset';
  };
  autoEdit?: {
    title?: string;
    description?: string;
    tags?: string[];
    coverPath?: string;
    videoPath?: string;
  };
  publish?: {
    platforms?: PlatformId[];
    scheduleAt?: string;
  };
  oneClickOptions?: OneClickVideoOptions;
  workflowRunId?: string;
  updatedAt?: string;
}

type Listener = (state: VideoPipelineState) => void;

const STORE_KEY = 'video_pipeline_v1';

let state: VideoPipelineState = {};
let hydrated = false;
const listeners = new Set<Listener>();

function notify(): void {
  for (const listener of listeners) {
    listener(state);
  }
}

async function persist(next: VideoPipelineState): Promise<void> {
  try {
    await localStore.setItem(STORE_KEY, next);
  } catch (error) {
    console.warn('[VideoPipeline] Failed to persist state:', error);
  }
}

export const videoPipeline = {
  async hydrate(): Promise<VideoPipelineState> {
    if (hydrated) return state;
    const stored = await localStore.getItem<VideoPipelineState>(STORE_KEY);
    state = stored ?? {};
    hydrated = true;
    notify();
    return state;
  },

  getState(): VideoPipelineState {
    return state;
  },

  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    listener(state);
    return () => listeners.delete(listener);
  },

  update(patch: Partial<VideoPipelineState>): VideoPipelineState {
    state = {
      ...state,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    notify();
    void persist(state);
    return state;
  },

  clear(keys?: Array<keyof VideoPipelineState>): VideoPipelineState {
    if (!keys || keys.length === 0) {
      state = {};
    } else {
      const next = { ...state };
      for (const key of keys) {
        delete next[key];
      }
      state = { ...next, updatedAt: new Date().toISOString() };
    }
    notify();
    void persist(state);
    return state;
  },
};

/**
 * 历史别名：保留 `aigcWorkflowHandoff` 这个旧名字作为 re-export，
 * 让 2.13 之前的 caller 不至于立刻编译失败。下个 release cycle 会删。
 * @deprecated Use `videoPipeline` instead.
 */
export const aigcWorkflowHandoff = videoPipeline;
export type AigcWorkflowHandoffState = VideoPipelineState;
export type AigcWorkflowSegment = VideoPipelineSegment;
