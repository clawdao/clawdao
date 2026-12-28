/**
 * useProjectMeta — read ProjectMeta for a single project (Plan 24)
 *
 * Reads `.clawdao/project.json` once on mount, then re-reads when
 * `bump` changes. The hook intentionally does NOT subscribe to file
 * watchers — re-reads are triggered by manual `bump` calls from
 * callers (ProjectCreateModal submit, backfill completion, retry).
 *
 * Renders degrade silently on `absent` / `incompatible` so the
 * caller can swap in a placeholder.
 */

import { useEffect, useState, useCallback } from 'react';
import { readProjectMeta } from '../services/projectMeta';
import type { ReadResult } from '../types';

export interface UseProjectMetaResult {
  state: ReadResult;
  loading: boolean;
  refresh: () => void;
}

export function useProjectMeta(projectRoot: string | undefined, bump = 0): UseProjectMetaResult {
  const [state, setState] = useState<ReadResult>({ status: 'absent' });
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!projectRoot) {
      setState({ status: 'absent' });
      return;
    }
    let cancelled = false;
    setLoading(true);
    readProjectMeta(projectRoot).then((res) => {
      if (!cancelled) {
        setState(res);
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [projectRoot, bump]);

  const refresh = useCallback(() => {
    if (!projectRoot) return;
    setLoading(true);
    readProjectMeta(projectRoot).then((res) => {
      setState(res);
      setLoading(false);
    });
  }, [projectRoot]);

  return { state, loading, refresh };
}