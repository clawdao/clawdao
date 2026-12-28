/**
 * SwitchHandler — Handles SWITCH_EMPLOYEE intents.
 *
 * Looks up the target employee by name (from intent.params.targetName)
 * and returns a reply with an optional SwitchCommand for the caller
 * to dispatch (e.g., navigate to the employee's stage view).
 */

import type { Handler, HandlerContext, ClassifyIntentResult } from '../intent-classifier';
import type { IntentResult } from '../../../orgs/director-core';
import type { SwitchCommand } from '../ceo-chat-service';

export class SwitchHandler implements Handler {
  async handle(intent: IntentResult, context: HandlerContext): Promise<ClassifyIntentResult> {
    const base: ClassifyIntentResult = {
      type: 'SWITCH_EMPLOYEE',
      params: intent.params,
      confidence: intent.confidence,
      llmCalled: false,
    };

    const targetName = intent.params.targetName as string | undefined;
    if (!targetName) {
      return { ...base, reply: '请指定要切换的员工。' };
    }

    const employee = context.employees.find(
      (e) => e.name === targetName || e.id === targetName,
    );

    if (!employee) {
      return { ...base, reply: `未找到员工 ${targetName}。` };
    }

    const command: SwitchCommand = {
      type: 'switch-employee',
      employeeId: employee.id,
      employeeName: employee.name,
    };

    return {
      ...base,
      reply: `已切换到 ${employee.name}`,
      command,
    };
  }
}
