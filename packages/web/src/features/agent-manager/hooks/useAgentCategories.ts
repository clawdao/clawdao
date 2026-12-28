import { useCallback } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../../../store';
import {
  fetchAgentPresets,
  createAgentPreset,
  updateAgentPreset,
  deleteAgentPreset,
  selectAllAgentPresets,
} from '../../../store/slices/agentPreset.slice';
import type { AgentPreset } from '@clawdao/shared-types';
import type { AgentCategory, CategoryConfig } from '../types';
import { CATEGORIES } from '../constants';

export function useAgentCategories() {
  const dispatch = useDispatch<AppDispatch>();
  const presets = useSelector(selectAllAgentPresets);
  const loading = useSelector((state: RootState) => state.agentPreset.loading);
  const error = useSelector((state: RootState) => state.agentPreset.error);

  const categories: CategoryConfig[] = CATEGORIES;

  const presetsByCategory = (presets as AgentPreset[]).reduce<Record<string, AgentPreset[]>>((acc: Record<string, AgentPreset[]>, preset: AgentPreset) => {
    const category = (preset.category as AgentCategory) ?? 'custom';
    if (!acc[category]) acc[category] = [];
    acc[category].push(preset);
    return acc;
  }, {});

  const categoryStats = categories.map((cat) => ({
    ...cat,
    count: presetsByCategory[cat.id]?.length ?? 0,
  }));

  const addPreset = useCallback(
    async (preset: Omit<AgentPreset, 'id' | 'createdAt' | 'updatedAt'>) => {
      try {
        await dispatch(createAgentPreset(preset)).unwrap();
        return { success: true as const };
      } catch (err) {
        return { success: false as const, error: err as string };
      }
    },
    [dispatch],
  );

  const modifyPreset = useCallback(
    async (id: string, updates: Partial<AgentPreset>) => {
      try {
        await dispatch(updateAgentPreset({ id, updates })).unwrap();
        return { success: true as const };
      } catch (err) {
        return { success: false as const, error: err as string };
      }
    },
    [dispatch],
  );

  const removePreset = useCallback(
    async (id: string) => {
      try {
        await dispatch(deleteAgentPreset(id)).unwrap();
        return { success: true as const };
      } catch (err) {
        return { success: false as const, error: err as string };
      }
    },
    [dispatch],
  );

  const refreshPresets = useCallback(async () => {
    try {
      await dispatch(fetchAgentPresets()).unwrap();
      return { success: true as const };
    } catch (err) {
      return { success: false as const, error: err as string };
    }
  }, [dispatch]);

  const applyPresetToEmployee = useCallback(
    (preset: AgentPreset): Partial<AgentPreset> => ({
      roleTitle: preset.roleTitle,
      roleGoal: preset.roleGoal,
      roleBackstory: preset.roleBackstory,
      icon: preset.icon,
      color: preset.color,
      category: preset.category,
      skills: preset.skills,
      tools: preset.tools,
      mcpServers: preset.mcpServers,
      identityMode: preset.identityMode,
      memoryMode: preset.memoryMode,
    }),
    [],
  );

  return {
    categories,
    presets,
    presetsByCategory,
    categoryStats,
    loading,
    error,
    addPreset,
    modifyPreset,
    removePreset,
    refreshPresets,
    applyPresetToEmployee,
  };
}
