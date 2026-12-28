/**
 * `src/server/project-port-conflict.ts` —— 端口冲突的**分类与文案**（纯函数）。
 *
 * ⭐ 为什么单独一个模块：`commands/` 下的导出**必须是注册过的命令**
 *   （`command-registry-integrity.test.ts` 钉死）⇒ 纯辅助函数放这里。
 *
 * ⭐ 2026-12-07 背景：`project_start` 曾把「上次留下的自家孤儿」一律报成
 *   「已被其它程序占用」——用户既不知道那是谁、也不敢杀。
 *   现在按占用者 cwd 是否落在项目目录内分两类说清楚。
 */

import { realpathSync } from 'fs';
import { resolve as resolvePath, sep } from 'path';

/**
 * 比较用的路径归一：绝对路径 + **realpath**。
 *
 * ⭐ 为什么必须 realpath：macOS 的 `/var` → `/private/var`、`/tmp` → `/private/tmp`
 *   是符号链接，而 `lsof` 返回的 cwd 是**解析后**的路径
 *   ⇒ 不 realpath 就会把「同一个目录」判成两个（2026-12-07 实测踩到）。
 */
function normalizeForCompare(p: string): string {
  const abs = resolvePath(p);
  try {
    return realpathSync(abs);
  } catch {
    return abs; // 目录不存在 / 无权限 ⇒ 退化成绝对路径比较
  }
}

/**
 * `child` 是不是落在 `parent` 目录内（含相等）。
 *
 * ⭐ 只用于**分类与报错文案**（占用者是不是这个项目自己的进程），
 *   **不是** kill 的闸门 —— 用户可能自己在终端里起了服务，杀它就是毁掉用户的东西。
 */
export function isPathInside(child: string, parent: string): boolean {
  const c = normalizeForCompare(child);
  const p = normalizeForCompare(parent);
  if (c === p) return true;
  return c.startsWith(p.endsWith(sep) ? p : p + sep);
}

/**
 * 端口冲突文案（**两类分开说**，别把「本项目自己的进程」说成「其它程序」）。
 *
 * - `foreign`：真·其它程序占着。
 * - `inProject`：占用者工作目录在本项目内 ⇒ 明说它可能是手动启动或上次残留，
 *   并且**明确告知 ClawDao 不会替用户结束它**（不误杀用户正在用的服务）。
 */
export function buildPortConflictMessage(foreign: string[], inProject: string[]): string {
  const parts: string[] = [];
  if (foreign.length > 0) parts.push(`端口 ${foreign.join('、')} 已被其它程序占用`);
  if (inProject.length > 0) {
    parts.push(
      `端口 ${inProject.join('、')} 被本项目目录下的进程占用` +
        '（可能是你手动启动的，或上次异常退出留下的残留；ClawDao 不会替你结束它）',
    );
  }
  return `${parts.join('；')}。请先在「设置」中修改端口，或停止占用进程后重试。`;
}
