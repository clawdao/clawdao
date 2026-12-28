/**
 * src/shell-tool.ts — 决定「这个会话该给 LLM 哪个 shell 工具」
 *
 * v1.0.33 / fix-09（Windows 兼容）
 *
 * ## 为什么要有这个模块
 *
 * 2026-10-20 用户在 Windows 上实测：CEO 派工装应用，员工回的是
 *
 *   > bash 工具不可用 —— 找不到 shell，`git clone` / `curl` / `bun|npm install` 全部不可用
 *
 * 查 Pi SDK 源码（`pi-coding-agent@1.3.0`）的真相是：
 *
 *   · `utils/shell.js → getShellConfig()`：Windows 上**只认 Git Bash**
 *     （`%ProgramFiles%\Git\bin\bash.exe` / `%ProgramFiles(x86)%\Git\bin\bash.exe`
 *     / PATH 上的 `bash.exe`），都找不到就**抛错**：
 *       "No bash shell found. Options: 1. Install Git for Windows: …"
 *     ⇒ **「没装 Git」＝「没有 bash」**（Git for Windows 才带 bash.exe）。
 *   · `core/tools/index.js → createCodingTools()`：默认工具集只有
 *     `[read, bash, edit, write]` —— **不含 powershell**。
 *   · 但 Pi **自带** `createPowerShellTool()`（用 `pwsh.exe` / `powershell.exe`，
 *     Windows 上必然存在，**不需要 Git**），只是默认没被装配进会话。
 *
 * ⇒ 结论：那台机器上，员工的工具箱里**唯一**的执行工具 `bash` 恰好是死的，
 *   而「Windows 原生的替代品」我们从来没给它。
 *   **它不是不肯试别的 —— 它没有别的可试。**
 *
 * ## 本模块的决策
 *
 * | 平台 | bash 可用 | 决策 |
 * |---|---|---|
 * | 非 Windows | — | 只用 bash（现状，不动） |
 * | Windows | 有 Git Bash | 只用 bash（它能用，别给模型两种语法） |
 * | Windows | 无 Git Bash | **换成 powershell**，并把 bash 从工具集里摘掉 |
 *
 * 「只给一个 shell」是刻意的：bash 语法 ≠ PowerShell 语法，
 * 两个都摆着只会让模型把 bash 语法写进 powershell 调用里。
 *
 * ⚠️ 摘掉 bash 还有一个副作用：模型**看不到**那个会抛
 *   "No bash shell found" 的工具 ⇒ 不会再先撞一次墙再放弃，
 *   而是直接用能用的那个。
 */

/** shell 工具决策结果。 */
export interface ShellToolPlan {
  /** 是否装配 Pi 的 `powershell` 工具 */
  usePowerShell: boolean;
  /** 是否把 `bash` 从工具集里排除（Windows 无 Git Bash 时） */
  excludeBash: boolean;
  /**
   * 给 LLM 的环境说明（追加到 system prompt）。
   * 空串 = 无需特别说明（当前 shell 就是 Pi 默认那个）。
   */
  note: string;
}

/** 探测 bash 是否可用所需的输入（可注入 ⇒ 纯函数可单测）。 */
export interface ShellProbe {
  /** `process.platform` */
  platform: string;
  /** 判断文件是否存在 */
  fileExists: (path: string) => boolean;
  /** 在 PATH 上找 bash（返回找到的第一个路径，找不到返回 null） */
  whichBash: () => string | null;
  /** 环境变量（找 Git Bash 的已知安装位置用） */
  env: Record<string, string | undefined>;
}

/**
 * Windows 上 Git Bash 的已知安装位置。
 * ⚠️ 与 Pi 的 `getShellConfig()` 保持一致 —— 判据必须同源，
 *    否则会出现「我们以为有 bash，Pi 认为没有」的错位。
 */
export function gitBashCandidates(env: Record<string, string | undefined>): string[] {
  const out: string[] = [];
  const programFiles = env['ProgramFiles'];
  if (programFiles) out.push(`${programFiles}\\Git\\bin\\bash.exe`);
  const programFilesX86 = env['ProgramFiles(x86)'];
  if (programFilesX86) out.push(`${programFilesX86}\\Git\\bin\\bash.exe`);
  return out;
}

/** bash 是否可用？（与 Pi 的解析顺序一致：已知安装位置 → PATH） */
export function isBashAvailable(probe: ShellProbe): boolean {
  if (probe.platform !== 'win32') {
    // 非 Windows：Pi 依次找 /bin/bash → PATH 上的 bash → 退回 sh。
    // sh 永远可用（POSIX 基础），所以视为「有 shell」。
    return true;
  }
  for (const candidate of gitBashCandidates(probe.env)) {
    if (probe.fileExists(candidate)) return true;
  }
  return probe.whichBash() !== null;
}

/** 决策：给模型哪个 shell。 */
export function planShellTool(probe: ShellProbe): ShellToolPlan {
  if (probe.platform !== 'win32') {
    return { usePowerShell: false, excludeBash: false, note: '' };
  }
  if (isBashAvailable(probe)) {
    // 装了 Git Bash ⇒ bash 能用，保持现状（模型熟悉的 bash 语法）
    return { usePowerShell: false, excludeBash: false, note: '' };
  }
  return {
    usePowerShell: true,
    excludeBash: true,
    note:
      '\n\n【执行环境】本机**没有安装 Git**，因此没有 bash / Git Bash 可用。\n' +
      '执行命令请一律使用 `powershell` 工具，并且使用 **PowerShell 语法**'
      + '（例如 `Invoke-WebRequest`、`Expand-Archive`、`& "C:\\path\\tool.exe"`），\n' +
      '不要使用 bash 语法（`&&`、`curl -O`、`tar -xf` 等在 PowerShell 里行为不同或不存在）。\n' +
      '如果某个步骤确实需要 Git，请如实告诉用户「本机未安装 Git」，不要反复重试。',
  };
}

/** 用真实文件系统 / PATH 构造探测输入。 */
export function defaultShellProbe(): ShellProbe {
  return {
    platform: process.platform,
    fileExists: (p: string) => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { existsSync } = require('fs');
        return existsSync(p);
      } catch {
        return false;
      }
    },
    whichBash: () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { spawnSync } = require('child_process');
        const cmd = process.platform === 'win32' ? 'where' : 'which';
        const out = spawnSync(cmd, ['bash'], { encoding: 'utf-8', timeout: 5000 });
        if (out.status !== 0 || !out.stdout) return null;
        const first = out.stdout.trim().split(/\r?\n/)[0]?.trim();
        return first ? first : null;
      } catch {
        return null;
      }
    },
    env: process.env as Record<string, string | undefined>,
  };
}

/** 进程级 memo 的 shell 计划（探测要 spawn `where bash`，不能每次调用都跑一遍）。 */
let _cachedPlan: ShellToolPlan | null = null;

/**
 * 进程级的 shell 计划（首次调用时探测，之后复用）。
 *
 * ⚠️ 为什么 memo：探测在 Windows 上要 spawn `where bash`（~50ms），
 *   而 fingerprint / prompt / 会话创建三处都要用。
 *   「用户中途装了 Git」这种边角不重新探测 —— 装了也不影响：
 *   PowerShell 照样能调 `git.exe`，不会因此失效。
 */
export function getShellToolPlan(): ShellToolPlan {
  if (!_cachedPlan) {
    _cachedPlan = planShellTool(defaultShellProbe());
  }
  return _cachedPlan;
}

/** 测试用：清掉 memo。 */
export function __resetShellToolPlanCache(): void {
  _cachedPlan = null;
}
