/**
 * orgTaskScheduler — capability-based task assignment.
 *
 * Given a task description and the employee roster, this module:
 * 1. Extracts keywords from the task description
 * 2. Scores each employee by matching their capabilities + skills
 * 3. Returns the best-matched employee id (or falls back to the CEO)
 *
 * Used by OrgChatPanel, CEO Chat, and direct task-creation flows
 * so the system works without requiring an LLM call for every assignment.
 */

import type { Employee } from '@clawdao/shared-types';

/** Category → capability keywords used for scoring. */
const CAPABILITY_KEYWORDS: Record<string, string[]> = {
  'content-writing': ['文案', '写作', '文章', '宣传语', '广告', '文案写手', 'content', 'writing', 'article', 'copywriting'],
  'design': ['设计', '海报', '图片', '视觉', '封面', 'logo', '设计稿', 'banner', 'design'],
  'web-development': ['网页', '网站', '前端', 'html', 'css', 'react', 'web', 'page'],
  'code-development': ['代码', '编程', 'bug', '程序', '开发', 'code', 'programming', 'development'],
  'customer-service': ['客服', '回复', '接待', '咨询', '答疑', 'support', 'service'],
  'live-streaming': ['直播', '推流', '开播', 'stream', 'broadcast'],
  'strategic-planning': ['战略', '规划', '方案', '项目', '管理', 'strategy', 'planning'],
  'data-analysis': ['数据', '分析', '统计', '报表', 'dashboard', 'data', 'analytics'],
  'video-production': ['视频', '剪辑', '拍摄', '短视频', 'video', 'edit'],
  'social-media': ['社交媒体', '小红书', '抖音', '公众号', '微博', 'social', 'weibo'],
};

/** Collect all unique capability keywords across all categories. */
const ALL_KEYWORDS = Object.values(CAPABILITY_KEYWORDS).flat();

/**
 * Score an employee against a task description.
 * Looks at both capabilities and skills arrays.
 */
function scoreEmployee(employee: Employee, description: string): number {
  const lower = description.toLowerCase();
  const pool = [
    ...(employee.capabilities ?? []),
    ...(employee.skills ?? []),
    employee.roleTitle ?? '',
    employee.title ?? '',
    employee.name,
  ].map((s) => s.toLowerCase());

  // Score: each keyword hit on the employee's capability set
  let score = 0;
  for (const keyword of ALL_KEYWORDS) {
    if (!lower.includes(keyword)) continue;
    // This keyword appears in the task; check if employee has relevant capability
    const matched = pool.some(
      (p) => p.includes(keyword) || keyword.includes(p),
    );
    if (matched) score += 2;
  }

  // Bonus: direct title match
  if (employee.roleTitle && lower.includes(employee.roleTitle.toLowerCase())) {
    score += 3;
  }
  if (employee.title && lower.includes(employee.title.toLowerCase())) {
    score += 2;
  }

  return score;
}

export interface AssignResult {
  assigneeId: string;
  assigneeName: string;
  score: number;
  fallback: boolean;
}

/**
 * Find the best employee for a given task description.
 *
 * @param description - The task content/description
 * @param employees  - Available employees
 * @param ceoId      - CEO employee id (fallback when no good match)
 * @param minScore   - Minimum score to consider a match "good" (default 2)
 */
export function findBestAssignee(
  description: string,
  employees: Employee[],
  ceoId?: string,
  minScore = 2,
): AssignResult {
  const lower = description.trim().toLowerCase();
  if (!lower || employees.length === 0) {
    return {
      assigneeId: ceoId ?? '',
      assigneeName: '未知',
      score: 0,
      fallback: true,
    };
  }

  // Score all non-CEO employees
  const scored = employees
    .filter((e) => e.id !== ceoId)
    .map((e) => ({
      employee: e,
      score: scoreEmployee(e, lower),
    }))
    .sort((a, b) => b.score - a.score);

  const best = scored[0];

  if (best && best.score >= minScore) {
    return {
      assigneeId: best.employee.id,
      assigneeName: best.employee.name,
      score: best.score,
      fallback: false,
    };
  }

  // Fallback to CEO
  const ceo = ceoId ? employees.find((e) => e.id === ceoId) : employees.find((e) => e.role === 'director');
  return {
    assigneeId: ceo?.id ?? employees[0]?.id ?? '',
    assigneeName: ceo?.name ?? employees[0]?.name ?? '未知',
    score: best?.score ?? 0,
    fallback: true,
  };
}

/**
 * Score breakdown for debugging/display.
 */
export function getScoreBreakdown(
  description: string,
  employees: Employee[],
): Array<{ employeeId: string; name: string; score: number; matched: string[] }> {
  const lower = description.toLowerCase();
  return employees
    .filter((e) => e.id !== 'user' && e.id !== 'system')
    .map((e) => {
      const pool = [
        ...(e.capabilities ?? []),
        ...(e.skills ?? []),
        e.roleTitle ?? '',
        e.title ?? '',
      ].map((s) => s.toLowerCase());

      const matched: string[] = [];
      let score = 0;
      for (const [cat, kws] of Object.entries(CAPABILITY_KEYWORDS)) {
        for (const kw of kws) {
          if (!lower.includes(kw)) continue;
          const hit = pool.some((p) => p.includes(kw) || kw.includes(p));
          if (hit) {
            matched.push(`${cat}:${kw}`);
            score += 2;
            break;
          }
        }
      }

      return { employeeId: e.id, name: e.name, score, matched };
    })
    .sort((a, b) => b.score - a.score);
}

export default findBestAssignee;
