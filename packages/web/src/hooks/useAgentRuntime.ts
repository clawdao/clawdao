import { useCallback } from 'react';
import { useSelector } from 'react-redux';
import type { RootState } from '../store';
import { agentRuntime } from '../services/piRuntimeManager';

export function useAgentRuntime() {
  const instances = useSelector((state: RootState) => state.agentRuntime.instances);
  const loading = useSelector((state: RootState) => state.agentRuntime.loading);
  const errors = useSelector((state: RootState) => state.agentRuntime.errors);

  const start = useCallback(
    (agentId: string) => agentRuntime.start(agentId),
    []
  );

  const stop = useCallback(
    (agentId: string) => agentRuntime.stop(agentId),
    []
  );

  const getInstance = useCallback(
    (agentId: string) => {
      return instances.find((i) => i.id === agentId);
    },
    [instances]
  );

  return {
    instances,
    loading,
    errors,
    start,
    stop,
    getInstance,
  };
}
