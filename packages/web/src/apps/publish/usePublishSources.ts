/**
 * apps/publish/usePublishSources.ts —— 统一发布页的「四类来源」数据钩子
 *
 * 技能 / MCP / 应用 需要异步读本机（SKILL.md、mcpRegistry、项目文件）；
 * 员工模板走 Redux。四类结果合成一份 `PublishSourceCollections`，切换类别零请求。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Project } from '../project/types';
import {
  buildEmployeeSources,
  loadAppSources,
  loadMcpSources,
  loadSkillSources,
  type PublishSourceItem,
} from '../../services/marketplace/publishSources';
import type { PublishKind } from '../../services/marketplace/publishParse';

export type PublishSourceCollections = Record<PublishKind, PublishSourceItem[]>;

export interface UsePublishSourcesResult {
  collections: PublishSourceCollections;
  setCollections: React.Dispatch<React.SetStateAction<PublishSourceCollections>>;
  loading: boolean;
  refresh: () => Promise<PublishSourceCollections>;
}

const emptyCollections = (): PublishSourceCollections => ({
  employee: [],
  skill: [],
  mcp: [],
  app: [],
});

export function usePublishSources(
  presets: unknown[],
  projects: Project[],
): UsePublishSourcesResult {
  const [collections, setCollections] = useState<PublishSourceCollections>(() => ({
    ...emptyCollections(),
    employee: buildEmployeeSources(presets),
  }));
  const [loading, setLoading] = useState(true);
  const presetsRef = useRef(presets);
  presetsRef.current = presets;
  const projectsRef = useRef(projects);
  projectsRef.current = projects;

  // Redux 员工模板变化（编辑 / 写回 / 新建）⇒ 立即重算「员工」一栏
  useEffect(() => {
    setCollections((prev) => ({ ...prev, employee: buildEmployeeSources(presets) }));
  }, [presets]);

  const refresh = useCallback(async (): Promise<PublishSourceCollections> => {
    setLoading(true);
    const [skill, mcp, app] = await Promise.all([
      loadSkillSources().catch(() => [] as PublishSourceItem[]),
      loadMcpSources().catch(() => [] as PublishSourceItem[]),
      loadAppSources(projectsRef.current).catch(() => [] as PublishSourceItem[]),
    ]);
    const next: PublishSourceCollections = {
      employee: buildEmployeeSources(presetsRef.current),
      skill,
      mcp,
      app,
    };
    setCollections(next);
    setLoading(false);
    return next;
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { collections, setCollections, loading, refresh };
}
