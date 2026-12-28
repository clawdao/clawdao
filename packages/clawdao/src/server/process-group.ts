/**
 * `src/server/process-group.ts` —— **进程组原语的唯一实现**（§10 单一机制）。
 *
 * ## 为什么抽出来
 *
 * 同一组原语（存活探测 / 整组 kill / 等它真的死）此前在两处各写了一份：
 *   - `aigc-runtime-registry.ts`（本地模型服务台账）
 *   - `commands/project-runtime.ts`（用户项目运行时）
 * 两份行为**已经漂移**：aigc 那份只有 POSIX 分支，project 那份多了 Windows
 * `taskkill /T /F`；`waitProcessGone` 只有 aigc 那份有。
 * ⇒ 收敛到这一份，两个调用方都从这里 import。
 *
 * ## 语义（照搬 aigc-runtime-registry 的实测结论）
 *
 * - `detached: true` 起的子进程**自成进程组**，父进程退出它不会死
 *   ⇒ 必须显式 `kill(-pid)` 整组回收，否则派生的孙进程会继续占端口。
 * - 只投递 SIGTERM ⇒ 进程可能还在收尾（关端口）⇒ 立刻起新的会**两个并存**
 *   ⇒ 需要 `waitProcessGone`。
 * - ⚠️ `process.on('exit')` 里**只能同步操作** ⇒ `killProcessGroup` 必须是同步的。
 */

import { spawn } from 'child_process';

/** 这个 pid 还活着吗？（信号 0 = 只检查不投递） */
export function isProcessAlive(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM = 进程存在但我们没权限 ⇒ 算活着。
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

/**
 * 杀掉一个**进程组**（`detached: true` 起的就是独立进程组）。
 *
 * ⚠️ 负号 pid = 整个进程组（这样 npm / tsx 派生的子进程也一起走）。
 * ⚠️ 只投递 SIGTERM（让服务自己清理）；要「确认它真的死了」用 `waitProcessGone`。
 * ⚠️ Windows 没有进程组信号 ⇒ `taskkill /T /F`（`/T` = 整棵树）。
 */
export function killProcessGroup(pid: number): void {
  if (!Number.isFinite(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* 已经死了 / taskkill 不可用 */
    }
    return;
  }
  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      /* 已经死了 */
    }
  }
}

/**
 * 等一个进程**真的死掉**（最多等 `timeoutMs`）。
 *
 * @returns 真的死了 ⇒ `true`；超时还活着 ⇒ `false`。
 */
export async function waitProcessGone(pid: number, timeoutMs = 1500): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return !isProcessAlive(pid);
}
