/**
 * v1.0.26 — 网络访问策略（plan 32 §8 / Stage B B-3）。
 *
 * 评估一次 HTTP 请求（url + method）：
 *   * URL 规则：pattern 用 glob 匹配（`http://10.*`、`https://api.github.com`）
 *   * method 规则：SecurityRule.method 与请求 method 相等即命中
 *   * 决策最严格优先（forbidden > prompt > allow，复用 strictestDecision）
 *
 * @module services/security/network-policy
 */

import type { PolicyVerdict, SecurityRule } from '@clawdao/shared-types';
import { matchGlob } from './file-policy';
import { strictestDecision } from './command-policy';

export class NetworkPolicy {
  constructor(private readonly rules: SecurityRule[]) {}

  /** 评估一次网络请求。 */
  evaluate(url: string, method: string = 'GET'): PolicyVerdict {
    const matched = this.rules.filter((rule) => {
      if (rule.target !== 'network' || !rule.enabled) return false;
      if (rule.method) {
        return rule.method.toUpperCase() === method.toUpperCase();
      }
      return matchGlob(url, rule.pattern);
    });
    return {
      decision: strictestDecision(matched),
      matchedRules: matched,
      justification: matched
        .map((r) => r.justification)
        .filter((j) => j.length > 0)
        .join('; '),
      subject: `${method.toUpperCase()} ${url}`,
    };
  }
}
