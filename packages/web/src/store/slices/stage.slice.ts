import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import type { RootState } from '../index';
import type { SubtitleLine } from '@clawdao/shared-types';

export interface PipLayoutEntry {
  employeeId: string;
  position: 'main' | 'left' | 'right' | 'corner';
}

export interface StageRuntimeState {
  spotlightEmployeeId: string | null;
  pipLayout: PipLayoutEntry[];
  subtitles: SubtitleLine[];
  isRecording: boolean;
  isLive: boolean;
  isExpanded: boolean;
  isChatExpanded: boolean;
  /**
   * 右侧 成员/任务/频道 面板（"舞台"）的开关状态。默认 false（折叠），
   * 用户点击聊天头部的 "右栏↔" 按钮后展开；与 isExpanded 互斥，进入
   * 全屏时自动折叠。
   */
  isStageOpen: boolean;
}

const initialState: StageRuntimeState = {
  spotlightEmployeeId: null,
  pipLayout: [],
  subtitles: [],
  isRecording: false,
  isLive: false,
  isExpanded: false,
  isChatExpanded: true,
  // v1.0.27 v7.9 — 默认折叠：用户反馈右侧栏占用 280-640px 屏幕空间，
  // 大部分时间是冗余的。点 "右栏↔" 按钮时再展开。
  isStageOpen: false,
};

const stageRuntimeSlice = createSlice({
  name: 'stageRuntime',
  initialState,
  reducers: {
    spotlightSet: (state, action: PayloadAction<string | null>) => {
      state.spotlightEmployeeId = action.payload;
    },
    pipAdd: (state, action: PayloadAction<string>) => {
      const id = action.payload;
      if (!state.pipLayout.some((entry) => entry.employeeId === id)) {
        state.pipLayout.push({ employeeId: id, position: 'corner' });
      }
    },
    pipRemove: (state, action: PayloadAction<string>) => {
      state.pipLayout = state.pipLayout.filter(
        (entry) => entry.employeeId !== action.payload
      );
    },
    pipSwapMain: (state, action: PayloadAction<string>) => {
      const targetId = action.payload;
      const currentMain = state.pipLayout.find((e) => e.position === 'main');
      const target = state.pipLayout.find((e) => e.employeeId === targetId);

      if (target) {
        // Demote current main to corner
        if (currentMain) {
          currentMain.position = 'corner';
        }
        // Promote target to main
        target.position = 'main';
      }
    },
    subtitleUpdated: (state, action: PayloadAction<SubtitleLine>) => {
      state.subtitles.push(action.payload);
      // Keep only last 50 subtitles
      if (state.subtitles.length > 50) {
        state.subtitles = state.subtitles.slice(-50);
      }
    },
    subtitlesCleared: (state) => {
      state.subtitles = [];
    },
    recordingStart: (state) => {
      state.isRecording = true;
    },
    recordingStop: (state) => {
      state.isRecording = false;
    },
    liveStart: (state) => {
      state.isLive = true;
    },
    liveStop: (state) => {
      state.isLive = false;
    },
    toggleExpanded: (state) => {
      state.isExpanded = !state.isExpanded;
      // Reset chat expansion when stage goes fullscreen
      if (state.isExpanded) {
        state.isChatExpanded = false;
        // Right "舞台" panel stays visible regardless of fullscreen toggle.
      }
    },
    toggleChatExpanded: (state) => {
      state.isChatExpanded = !state.isChatExpanded;
      // Reset stage fullscreen when chat expands
      if (state.isChatExpanded) {
        state.isExpanded = false;
        // Right "舞台" panel stays visible when chat expands — user
        // asked for it to remain visible no matter what.
      }
    },
    /**
     * v1.0.27 v7.9 — 真正的双向 toggle：之前 v1.0.27 收尾批把这里写成了
     * idempotent always-force-on（注释说"如果需要 toggle 加个独立 action"），
     * 结果用户点 "舞台↔" 按钮只能展开、无法折叠。改回正常 toggle。
     *
     * 用户原话：「添加一个按钮，将右侧栏进行折叠吧，而且默认折叠」——
     * 默认值改 false 配合 toggle，用户能自由展开/折叠。
     */
    toggleStageOpen: (state) => {
      state.isStageOpen = !state.isStageOpen;
      // When the user explicitly opens the right panel, exit fullscreen
      // so the layout doesn't stay cramped. Folding (isStageOpen=false)
      // doesn't change isExpanded — user can keep main-stage fullscreen
      // with the right panel hidden.
      if (state.isStageOpen && state.isExpanded) {
        state.isExpanded = false;
      }
    },
  },
});

export const {
  spotlightSet,
  pipAdd,
  pipRemove,
  pipSwapMain,
  subtitleUpdated,
  subtitlesCleared,
  recordingStart,
  recordingStop,
  liveStart,
  liveStop,
  toggleExpanded,
  toggleChatExpanded,
  toggleStageOpen,
} = stageRuntimeSlice.actions;

// Selectors
export const selectSpotlightEmployeeId = (state: RootState) =>
  state.stageRuntime.spotlightEmployeeId;
export const selectPipLayout = (state: RootState) =>
  state.stageRuntime.pipLayout;
/** @deprecated Use selectPipLayout instead — kept for backward compatibility */
export const selectPipEmployeeIds = (state: RootState) =>
  state.stageRuntime.pipLayout.map((entry) => entry.employeeId);
export const selectSubtitles = (state: RootState) => state.stageRuntime.subtitles;
export const selectIsRecording = (state: RootState) => state.stageRuntime.isRecording;
export const selectIsLive = (state: RootState) => state.stageRuntime.isLive;
export const selectIsExpanded = (state: RootState) => state.stageRuntime.isExpanded;
export const selectIsChatExpanded = (state: RootState) => state.stageRuntime.isChatExpanded;
export const selectIsStageOpen = (state: RootState) => state.stageRuntime.isStageOpen;

export default stageRuntimeSlice.reducer;
