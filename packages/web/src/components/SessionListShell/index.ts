/**
 * SessionListShell —— 会话列共享模块的出口。
 *
 * 老板页（main-stage / right-panel session-list 变体）与员工页
 * （SessionPanel / SessionSidebar）的会话列 UI 从这里取：
 * - `SessionColumnShell`   列外壳（拖宽 + 折叠进左侧边沿 + 持久化）
 * - `SessionListHeader`    固定头部（新建会话 + 搜索会话）
 * - `SessionSectionHeader` 分区标签（置顶 / 应用 / 任务…）
 * - `SessionGroupHeader`   应用分组头（折叠 + 「+」为该应用建会话）
 *
 * 批注 2026-12-13 三次：「这部分功能老板页和员工页高度重复，
 * 把它们的 UI 抽取出来作为一个共享模块，数据和功能仍然保持原来的」。
 * ⇒ 壳与骨架在这里，数据 / 行为（sessions 来源、建会话逻辑、菜单）
 *   全部留在各自页面。
 */
export { SessionColumnShell } from './SessionColumnShell';
export type { SessionColumnShellProps } from './SessionColumnShell';
export { SessionListHeader } from './SessionListHeader';
export type { SessionListHeaderProps } from './SessionListHeader';
export { SessionSectionHeader } from './SessionSectionHeader';
export type { SessionSectionHeaderProps } from './SessionSectionHeader';
export { SessionGroupHeader } from './SessionGroupHeader';
export type { SessionGroupHeaderProps } from './SessionGroupHeader';
