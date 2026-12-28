/**
 * v1.0.26 — 命令策略引擎（plan 32 §5.1 / Stage B B-1）。
 *
 * 纯函数式评估：bash 命令 → PolicyVerdict。
 * 决策优先级（§12 风险表「策略规则冲突」）：forbidden > prompt > allow。
 *
 * 模式匹配（`matches`，导出供 file/network 复用 —— §10 单一机制）：
 *   * 尾部 `*`：前缀匹配（`sudo *` 命中 `sudo rm ...`）
 *   * 含 `*` / `?`：通配正则（`*` → `.*`，`?` → `.`）
 *   * 其余：子串匹配（`rm -rf` 命中 `rm -rf /tmp/x`）——比 plan 的精确匹配
 *     更符合「危险片段」语义：agent 写的命令几乎总带参数。
 *
 * @module services/security/command-policy
 */

import type { PolicyVerdict, RuleDecision, SecurityRule } from '@clawdao/shared-types';

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 命令/路径模式匹配（glob 风格）。 */
export function matchesPattern(subject: string, pattern: string): boolean {
  const trimmed = pattern.trim();
  if (trimmed === '') return false;
  if (trimmed.endsWith('*')) {
    const prefix = trimmed.slice(0, -1).trim();
    if (!trimmed.slice(0, -1).includes('*') && !trimmed.includes('?')) {
      // 纯前缀匹配
      return subject.startsWith(prefix);
    }
  }
  if (trimmed.includes('*') || trimmed.includes('?')) {
    const regex = new RegExp(
      '^' + trimmed.split('').map((ch) => (ch === '*' ? '.*' : ch === '?' ? '.' : escapeRegex(ch))).join('') + '$',
    );
    return regex.test(subject);
  }
  // 子串匹配：危险片段出现在命令任意位置都算命中
  return subject.includes(trimmed);
}

/** 最严格决策优先：forbidden > prompt > allow。 */
export function strictestDecision(rules: SecurityRule[]): RuleDecision {
  const decisions = rules.map((r) => r.decision);
  if (decisions.includes('forbidden')) return 'forbidden';
  if (decisions.includes('prompt')) return 'prompt';
  return 'allow';
}

export class CommandPolicy {
  constructor(private readonly rules: SecurityRule[]) {}

  /** 评估一条 bash 命令。 */
  evaluate(command: string): PolicyVerdict {
    const matched = this.rules.filter(
      (r) => r.target === 'command' && r.enabled && matchesPattern(command, r.pattern),
    );
    return {
      decision: strictestDecision(matched),
      matchedRules: matched,
      justification: matched
        .map((r) => r.justification)
        .filter((j) => j.length > 0)
        .join('; '),
      subject: command,
    };
  }
}
