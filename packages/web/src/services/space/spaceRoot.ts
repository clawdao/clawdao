/**
 * services/space/spaceRoot —— **空间根在渲染进程的唯一出口**（plan 166 W0-8 / D13）。
 *
 * ## 为什么要有这个文件
 *
 * 空间根的真值今天散在多处（Tauri `settings.json` 的 `workspaceRoot`、
 * `localStorage` 兜底、`getWorkspacePath()` 默认值），而 sidecar 只知道默认
 * `~/ClawDao` ⇒ 用户自定义过空间根之后，索引 / 系统提示词 / 工具面都会指向错的根。
 *
 * W0-8 把真值下沉 sidecar（`space_settings` 单行表 + `space_get_root` /
 * `space_set_root`）⇒ 渲染进程**只留这一个出口**：
 *
 * | 用途 | 函数 |
 * |---|---|
 * | 读空间根（启动 / 恢复） | `getSpaceRoot()` |
 * | 改空间根（目录选择器 / 旧数据迁移） | `setSpaceRoot(path)` |
 *
 * ## ⭐ 返回值必须校验（React #31 的教训）
 *
 * 2026-10-23 真机：浏览器形态下 `get_clawdao_home` 在 gateway 侧回 501 ⇒
 * `invoke` 返回了一个**对象**，被当成路径塞进 redux ⇒ 「空间」页整页白屏。
 * ⇒ 这里**只接受非空字符串**的 `rootPath`，拿到别的一律抛错，由调用方回落。
 *
 * 守卫：`packages/clawdao/src/server/__tests__/space-root-single-source.test.ts`
 * 断言全仓只有本文件 `invoke` 这两条命令（避免第二个出口）。
 */

import { invoke } from '../tauri';

/** sidecar `space_get_root` / `space_set_root` 的返回形状。 */
export interface SpaceRootInfo {
  /** 空间根绝对路径（sidecar 已展开 `~` 并 `resolve`）。 */
  rootPath: string;
  /**
   * `'db'` = 用户配置过；`'default'` = 没配置过，sidecar 回落 `getClawdaoHome()`。
   * ⭐ 迁移分支靠它决定要不要把 Tauri store 的老值搬过去。
   */
  source: 'db' | 'default';
  /** 配置写入时间（RFC3339）；`source === 'default'` 时为 `null`。 */
  updatedAt: string | null;
}

/** 纵深防御：只接受形状正确的返回，其余一律抛错（宁可不恢复，也不要污染全局状态）。 */
function assertSpaceRootInfo(raw: unknown): SpaceRootInfo {
  if (!raw || typeof raw !== 'object') {
    throw new Error(
      `space root command returned a non-object value (${typeof raw}) — refusing to use it`,
    );
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.rootPath !== 'string' || r.rootPath.length === 0) {
    throw new Error(
      `space root command returned an invalid rootPath (${typeof r.rootPath}) — refusing to use it`,
    );
  }
  return {
    rootPath: r.rootPath,
    source: r.source === 'db' ? 'db' : 'default',
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : null,
  };
}

/** 读空间根（sidecar 真值；没配置过时 sidecar 回落默认并如实标注 `source`）。 */
export async function getSpaceRoot(): Promise<SpaceRootInfo> {
  return assertSpaceRootInfo(await invoke<unknown>('space_get_root'));
}

/**
 * 写空间根（sidecar 唯一写点；目录不存在时 sidecar 会创建）。
 *
 * ⚠️ 失败必须让调用方看见（抛错）—— 静默失败会让「界面显示的根」与
 * 「sidecar 实际用的根」长期不一致，而这种漂移只在换形态/重启后才暴露。
 */
export async function setSpaceRoot(path: string): Promise<SpaceRootInfo> {
  return assertSpaceRootInfo(await invoke<unknown>('space_set_root', { rootPath: path }));
}
