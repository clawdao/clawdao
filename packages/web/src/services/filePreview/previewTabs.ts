/**
 * 文件预览多标签页 —— **偏好定义 + 路径归一的唯一来源**。
 *
 * ## 为什么单独一个模块
 *
 * 这个特性有三类消费者，它们必须对同一份默认值/范围/归一规则达成一致：
 *
 *   1. `services/settings.ts` —— 把用户偏好写进 `AppSettings.filePreview`
 *      并做旧版本数据兜底（老用户没有这个字段）；
 *   2. `store/slices/file.slice.ts` —— 打开文件时决定「新建标签」还是
 *      「复用已有标签」、按上限淘汰最久未激活的标签；
 *   3. 设置面板 / 预览面板 —— 渲染开关与标签名。
 *
 * 三处各写一份默认值（10 / true / …）就会漂移；这里集中一份。
 *
 * ## 归一规则
 *
 * ⭐ **路径必须归一成「相对 root」**，否则同一个文件会开出两个标签：
 *   - 目录树 / 文件列表点击 → `previewFile.path` 已经是相对路径；
 *   - 聊天产物 / 待办跳转（`revealInDock`）→ `fsEntryFromPath()` 合成的是
 *     **绝对路径**。
 *   同一个 `课程简介-v3.html` 从两个入口打开，`'课程简介-v3.html'` 与
 *   `'/Users/me/app/课程简介-v3.html'` 是两条不同的 key ⇒ 两个标签。
 *   归一后两者都是相对路径（顺带让 `PreviewPanel` 的 `root + '/' + path`
 *   与目录树高亮都对得上）。
 *
 * ⚠️ 归一**只对 root 之内的绝对路径**生效；root 之外（或 root 为空 /
 *    Windows 盘符路径不以 root 开头）原样保留 —— 不能把别的路径「猜」成
 *    相对路径。分隔符两种都认（`/` 与 `\`），输出统一 `/`。
 */

/** 用户可配置的文件预览偏好（持久化在 `AppSettings.filePreview`）。 */
export interface FilePreviewPrefs {
  /** 是否启用多文件标签页。关闭后预览区一次只显示一个文件（旧行为）。 */
  tabsEnabled: boolean;
  /** 标签页上限（3~30）。超出后自动关闭最久未激活的标签。 */
  maxTabs: number;
}

export const PREVIEW_TABS_MIN = 3;
export const PREVIEW_TABS_MAX = 30;
export const DEFAULT_PREVIEW_TABS = 10;

export const DEFAULT_FILE_PREVIEW_PREFS: Readonly<FilePreviewPrefs> = Object.freeze({
  tabsEnabled: true,
  maxTabs: DEFAULT_PREVIEW_TABS,
});

/** 把任意输入夹到 `[PREVIEW_TABS_MIN, PREVIEW_TABS_MAX]`；非法值回落默认。 */
export function clampPreviewMaxTabs(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_PREVIEW_TABS;
  return Math.min(PREVIEW_TABS_MAX, Math.max(PREVIEW_TABS_MIN, Math.floor(n)));
}

/**
 * 把持久化出来的（可能缺字段 / 脏字段 / 老版本的）偏好归一成完整对象。
 */
export function normalizeFilePreviewPrefs(value: unknown): FilePreviewPrefs {
  if (!value || typeof value !== 'object') {
    return { ...DEFAULT_FILE_PREVIEW_PREFS };
  }
  const raw = value as Partial<FilePreviewPrefs>;
  return {
    tabsEnabled:
      typeof raw.tabsEnabled === 'boolean'
        ? raw.tabsEnabled
        : DEFAULT_FILE_PREVIEW_PREFS.tabsEnabled,
    maxTabs: clampPreviewMaxTabs(raw.maxTabs),
  };
}

/**
 * 从设置对象里读偏好（设置还没加载 / 测试里没有 settings slice 时回落默认）。
 * `settings` 只取 `filePreview` 一个字段，用 `unknown` 保持本模块零依赖。
 */
export function readFilePreviewPrefs(settings: unknown): FilePreviewPrefs {
  if (!settings || typeof settings !== 'object') {
    return { ...DEFAULT_FILE_PREVIEW_PREFS };
  }
  return normalizeFilePreviewPrefs((settings as { filePreview?: unknown }).filePreview);
}

/**
 * 把「root + 相对路径 / root 内的绝对路径」统一成相对路径。
 *
 * | root | path | 结果 |
 * |---|---|---|
 * | `/a/app` | `docs/x.md` | `docs/x.md` |
 * | `/a/app` | `/a/app/docs/x.md` | `docs/x.md` |
 * | `/a/app/` | `/a/app` | `.` |
 * | `/a/app` | `/elsewhere/x.md` | `/elsewhere/x.md`（原样） |
 * | `''` | `/elsewhere/x.md` | `/elsewhere/x.md`（原样） |
 */
export function normalizePreviewPath(rootPath: string, path: string): string {
  if (!rootPath || !path) return path;
  const root = rootPath.replace(/[\\/]+$/, '');
  if (!root) return path;
  if (path === root) return '.';

  // 两种分隔符都要认：Windows 上 `fsEntryFromPath` 合成的是反斜杠路径。
  const separators = ['/', '\\'];
  for (const sep of separators) {
    if (path.startsWith(root + sep)) {
      return path.slice(root.length + 1).split(/[\\/]+/).filter(Boolean).join('/');
    }
  }
  return path;
}
