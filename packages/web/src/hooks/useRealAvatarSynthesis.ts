/**
 * useRealAvatarSynthesis Hook
 * Manages video synthesis lifecycle: submit → poll → result.
 */

import { useState, useCallback, useRef, useEffect } from 'react';
import {
  synthesizeRealAvatarVideo,
  querySynthesisProgress,
} from '../services/realAvatarService';

const POLL_INTERVAL = 2000; // 2 seconds
const MAX_POLL_DURATION = 5 * 60 * 1000; // 5 minutes

export interface SynthesisState {
  status: 'idle' | 'synthesizing' | 'success' | 'fail';
  progress: number;
  videoUrl: string | null;
  error: string | null;
}

export function useRealAvatarSynthesis() {
  const [state, setState] = useState<SynthesisState>({
    status: 'idle',
    progress: 0,
    videoUrl: null,
    error: null,
  });

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startTimeRef = useRef<number>(0);

  const clearPoll = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const startSynthesis = useCallback(
    async (modelId: string, audioFilePath: string, text?: string) => {
      clearPoll();
      setState({ status: 'synthesizing', progress: 0, videoUrl: null, error: null });
      startTimeRef.current = Date.now();

      try {
        const result = await synthesizeRealAvatarVideo({
          modelId,
          audioFilePath,
          text,
        });

        if (result.status === 'fail') {
          setState({
            status: 'fail',
            progress: 0,
            videoUrl: null,
            error: result.message || '合成任务提交失败',
          });
          return;
        }

        // Start polling
        const taskCode = result.taskCode;
        pollTimerRef.current = setInterval(async () => {
          // Check timeout
          if (Date.now() - startTimeRef.current > MAX_POLL_DURATION) {
            clearPoll();
            setState({
              status: 'fail',
              progress: 0,
              videoUrl: null,
              error: '合成超时，请稍后重试',
            });
            return;
          }

          try {
            const progress = await querySynthesisProgress(taskCode);

            if (progress.status === 'success' && progress.videoUrl) {
              clearPoll();
              setState({
                status: 'success',
                progress: 100,
                videoUrl: progress.videoUrl,
                error: null,
              });
            } else if (progress.status === 'fail') {
              clearPoll();
              setState({
                status: 'fail',
                progress: 0,
                videoUrl: null,
                error: progress.message || '合成失败',
              });
            } else {
              setState((prev) => ({
                ...prev,
                progress: progress.progress || prev.progress + 5,
              }));
            }
          } catch (e) {
            // Continue polling on transient errors
          }
        }, POLL_INTERVAL);
      } catch (e) {
        setState({
          status: 'fail',
          progress: 0,
          videoUrl: null,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    },
    [clearPoll]
  );

  const reset = useCallback(() => {
    clearPoll();
    setState({ status: 'idle', progress: 0, videoUrl: null, error: null });
  }, [clearPoll]);

  // Cleanup on unmount
  useEffect(() => {
    return () => clearPoll();
  }, [clearPoll]);

  return {
    ...state,
    startSynthesis,
    reset,
    isSynthesizing: state.status === 'synthesizing',
    isSuccess: state.status === 'success',
    isFailed: state.status === 'fail',
  };
}
