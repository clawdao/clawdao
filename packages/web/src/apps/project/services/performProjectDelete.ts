/**
 * performProjectDelete — 项目删除/归档的统一执行入口
 *
 * 三个删除入口（项目卡片菜单、Chat 项目下拉、侧栏 ⋮ 菜单）共用此函数，
 * 保证行为一致：
 *  - archive        → 仅归档（可恢复，文件保留）
 *  - remove         → 从 ClawDao 移除（写墓碑防复活），保留本地文件夹
 *  - remove-delete  → 移除 + 永久删除磁盘文件夹（不可恢复）
 *
 * remove / remove-delete 都会先解绑指向该项目的 session.projectId，
 * 避免留下悬空引用（此前只有侧栏入口做了这件事）。
 */
import type { AppDispatch } from '../../../store';
import { store } from '../../../store';
import { archiveProject, deleteProject } from '../../../store/slices/project.slice';
import { updateSessionProjectId } from '../../../store/sessionSlice';
import type { DeleteChoice } from '../components/DeleteProjectDialog';

export async function performProjectDelete(
  dispatch: AppDispatch,
  project: { id: string; path: string },
  choice: DeleteChoice,
): Promise<void> {
  if (choice === 'archive') {
    dispatch(archiveProject(project.id));
    return;
  }

  // 解绑所有指向该项目的会话
  const sessions =
    (store.getState() as any).session?.sessions?.filter(
      (s: { projectId: string | null }) => s.projectId === project.id,
    ) ?? [];
  for (const s of sessions) {
    void dispatch(updateSessionProjectId({ sessionId: s.id, projectId: null }));
  }

  if (choice === 'remove-delete' && project.path) {
    try {
      const { invoke } = await import('@/services/tauri');
      await invoke('remove_directory', { path: project.path });
    } catch (e) {
      // ponytail: 即便磁盘删除失败也继续从列表移除——用户已明确要求移除。
      console.error('[performProjectDelete] remove_directory failed:', e);
    }
  }

  dispatch(deleteProject(project.id)); // reducer 内部写墓碑
}
