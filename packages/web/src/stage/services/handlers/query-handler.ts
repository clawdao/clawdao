/**
 * QueryHandler — Handles QUERY_STATUS intents.
 *
 * Looks up the target employee by name (from intent.params.targetName)
 * and returns a human-readable status message.
 */

import type { Handler, HandlerContext, ClassifyIntentResult } from '../intent-classifier';
import type { IntentResult } from '../../../orgs/director-core';

const STATUS_LABELS: Record<string, string> = {
  created: '已创建',
  ready: '就绪',
  working: '工作中',
  idle: '空闲',
  error: '异常',
  offline: '离线',
};

export class QueryHandler implements Handler {
  async handle(intent: IntentResult, context: HandlerContext): Promise<ClassifyIntentResult> {
    const base: ClassifyIntentResult = {
      type: 'QUERY_STATUS',
      params: intent.params,
      confidence: intent.confidence,
      llmCalled: false,
    };

    const targetName = intent.params.targetName as string | undefined;
    if (!targetName) {
      return { ...base, reply: '请指定要查询的员工。' };
    }

    const employee = context.employees.find(
      (e) => e.name === targetName || e.id === targetName,
    );

    if (!employee) {
      return { ...base, reply: `未找到员工 ${targetName}。` };
    }

    const label = STATUS_LABELS[employee.status] || employee.status;
    return { ...base, reply: `${employee.name} 当前状态: ${label}` };
  }
}
