/**
 * useRealAvatar Hook
 * Monitors real avatar service status and provides GPU/service availability.
 */

import { useEffect, useRef, useCallback } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../store';
import {
  fetchPrerequisites,
  setServiceStatus,
} from '../store/realAvatarSlice';
import {
  getRealAvatarServiceStatus,
} from '../services/realAvatarService';

const HEALTH_CHECK_INTERVAL = 30000; // 30 seconds

export function useRealAvatar() {
  const dispatch = useDispatch<AppDispatch>();
  const {
    prerequisites,
    serviceStatus,
    models,
    selectedModelId,
    trainingTask,
    synthesisTask,
    loading,
    error,
  } = useSelector((state: RootState) => state.realAvatar);

  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  /** Run one-time prerequisite check */
  const checkPrerequisites = useCallback(() => {
    dispatch(fetchPrerequisites());
  }, [dispatch]);

  /** Start periodic health check */
  const startHealthCheck = useCallback(() => {
    if (intervalRef.current) return;

    intervalRef.current = setInterval(async () => {
      try {
        const status = await getRealAvatarServiceStatus();
        if (status.state === 'running') {
          dispatch(setServiceStatus('ready'));
        } else if (status.state === 'error') {
          dispatch(setServiceStatus('error'));
        } else {
          dispatch(setServiceStatus('not_ready'));
        }
      } catch {
        dispatch(setServiceStatus('error'));
      }
    }, HEALTH_CHECK_INTERVAL);
  }, [dispatch]);

  /** Stop periodic health check */
  const stopHealthCheck = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }, []);

  /** Auto-start health check on mount */
  useEffect(() => {
    checkPrerequisites();
    startHealthCheck();
    return () => stopHealthCheck();
  }, [checkPrerequisites, startHealthCheck, stopHealthCheck]);

  const selectedModel = models.find((m) => m.id === selectedModelId) || null;

  return {
    // State
    prerequisites,
    serviceStatus,
    models,
    selectedModel,
    selectedModelId,
    trainingTask,
    synthesisTask,
    loading,
    error,

    // Actions
    checkPrerequisites,
    startHealthCheck,
    stopHealthCheck,

    // Computed
    isReady: serviceStatus === 'ready',
    hasDocker: prerequisites?.dockerInstalled ?? false,
    hasGpu: prerequisites?.nvidiaGpuAvailable ?? false,
    duixRunning: prerequisites?.duixServiceRunning ?? false,
  };
}
