/**
 * v1.0.26 — 文件写入保护策略（plan 32 §7 / Stage B B-2）。
 *
 * 路径三段判定（forbidden > needsApproval > allowed，未匹配默认拒绝）：
 *   * forbiddenPaths：直接拒绝（.ssh / etc 等）
 *   * needsApproval：放行但需审批（.env  / key  / secret / token 等）
 *   * allowedPaths：直接放行（workspace / .clawdao 等）
 *
 * glob 语义（`matchGlob`，供三档 FilePolicyConfig 复用）：
 *   * 「glob 双星」跨目录任意匹配（含 0 层）
 *   * 「单星」单层内任意字符（不跨 /）
 *   * 「波浪号」开头展开为 homeDir（注入，默认 process.env.HOME）
 *
 * @module services/security/file-policy
 */

import type { FilePolicyConfig, FileWriteCheck } from '@clawdao/shared-types';

/**
 * 2026-09-16 — 运行时补丁：把「当前会话的沙箱根」拼进 allowedPaths。
 *
 * 背景（用户报的 bug）：沙箱内写文件被拒 —— `触发词手册.md 不在允许写入的
 * 路径列表中`。两层原因：
 *   1. 渲染进程里 `process.env.HOME` 是 undefined（vite 只 define 了
 *      `__APP_WEB_MODE__`），于是 DEFAULT_FILE_POLICY 里所有 `~/...` 模式
 *      永远匹配不上，成了死规则；
 *   2. 唯一能命中的那条例外（glob 双星 + `workspace` 段）还是旧目录名 ——
 *      用户数据目录早已从 `~/workspace/` 改名 `~/ClawDao/`。
 * 结果是 review 模式下「一切皆默认拒绝」。
 *
 * 语义（用户明确要求）：**只要在当前应用目录（沙箱）里，agent 有完整权限**。
 * 所以沙箱根由调用方在运行时提供（会话 cwd / 当前应用 path），静态默认策略
 * 只兜底系统级 forbidden。
 */
export function withSandboxRoot(
  config: FilePolicyConfig,
  sandboxRoot?: string | null,
): FilePolicyConfig {
  const root = sandboxRoot ? normalizePath(sandboxRoot) : '';
  if (!root) return config;
  const pattern = `${root}/**`;
  if (config.allowedPaths.includes(pattern)) return config;
  return { ...config, allowedPaths: [...config.allowedPaths, pattern] };
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 路径归一化：反斜杠 → 正斜杠、去尾部斜杠、展开 `~`。 */
export function normalizePath(path: string, homeDir?: string): string {
  let normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  const home = homeDir ?? (typeof process !== 'undefined' ? process.env['HOME'] : undefined);
  if (normalized.startsWith('~/') && home) {
    normalized = home.replace(/\\/g, '/') + normalized.slice(1);
  } else if (normalized === '~' && home) {
    normalized = home.replace(/\\/g, '/');
  }
  return normalized;
}

/** glob → RegExp。`segments` 语义见模块注释。 */
export function globToRegex(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/');
  let out = '';
  let i = 0;
  while (i < normalized.length) {
    if (normalized.startsWith('**/', i)) {
      out += '(?:.*/)?';
      i += 3;
    } else if (normalized[i] === '*' && normalized[i + 1] === '*') {
      out += '.*';
      i += 2;
    } else if (normalized[i] === '*') {
      out += '[^/]*';
      i += 1;
    } else if (normalized[i] === '?') {
      out += '[^/]';
      i += 1;
    } else {
      out += escapeRegex(normalized[i]);
      i += 1;
    }
  }
  return new RegExp('^' + out + '$');
}

/** glob 匹配（pattern 里的 `~` 同样展开）。 */
export function matchGlob(path: string, pattern: string, homeDir?: string): boolean {
  const p = normalizePath(path, homeDir);
  const pat = normalizePath(pattern, homeDir);
  return globToRegex(pat).test(p);
}

export class FileWritePolicy {
  constructor(
    private readonly config: FilePolicyConfig,
    private readonly homeDir?: string,
  ) {}

  /** 便于调用方检查 / 测试：当前生效的配置（含运行时注入的沙箱根）。 */
  getConfig(): FilePolicyConfig {
    return this.config;
  }

  /** 判定一次写入（plan 32 §7.2 checkFileWriteSafety）。 */
  check(filePath: string): FileWriteCheck {
    const normalized = normalizePath(filePath, this.homeDir);

    for (const pattern of this.config.forbiddenPaths) {
      if (matchGlob(normalized, pattern, this.homeDir)) {
        return {
          allowed: false,
          needsApproval: false,
          reason: `${filePath} 在禁止写入列表中（${pattern}）`,
        };
      }
    }
    for (const pattern of this.config.needsApproval) {
      if (matchGlob(normalized, pattern, this.homeDir)) {
        return { allowed: true, needsApproval: true, reason: pattern };
      }
    }
    for (const pattern of this.config.allowedPaths) {
      if (matchGlob(normalized, pattern, this.homeDir)) {
        return { allowed: true, needsApproval: false };
      }
    }
    return {
      allowed: false,
      needsApproval: false,
      reason: `${filePath} 不在允许写入的路径列表中`,
    };
  }
}
