/**
 * issue-agent/eval —— 分诊/修复输出评测（plan 099 / Phase 5）
 *
 * 纯函数：把模型输出（JSON）与期望字段逐项比对；不调用网络。
 * 用法：`bun run src/server/issue-agent/eval/cli.ts outputs.json`
 *
 * 期望字段：
 *   - type: crash/bug/feature/question/feedback/security/docs
 *   - priority: 0~3
 *   - needsInfo: 是否需要向作者补充信息
 *   - duplicateOf?: 可选；命中即要求相等
 */
export interface TriageOutput {
  type?: string;
  priority?: number;
  needsInfo?: boolean;
  duplicateOf?: string | null;
}

export interface EvalCase {
  id: string;
  title: string;
  body: string;
  env?: Record<string, unknown>;
  expected: TriageOutput;
}

export interface EvalResult {
  id: string;
  passed: boolean;
  score: number;
  errors: string[];
}

export function scoreTriage(output: TriageOutput, expected: TriageOutput): EvalResult {
  const errors: string[] = [];
  let checks = 0;
  let passed = 0;

  const check = (name: string, ok: boolean) => {
    checks += 1;
    if (ok) passed += 1;
    else errors.push(name);
  };

  if (expected.type !== undefined) check('type', output.type === expected.type);
  if (expected.priority !== undefined) check('priority', Number(output.priority) === Number(expected.priority));
  if (expected.needsInfo !== undefined) check('needsInfo', Boolean(output.needsInfo) === Boolean(expected.needsInfo));
  if (expected.duplicateOf !== undefined) {
    check('duplicateOf', String(output.duplicateOf || '') === String(expected.duplicateOf));
  }

  return {
    id: '',
    passed: errors.length === 0,
    score: checks === 0 ? 0 : Math.round((passed / checks) * 100),
    errors,
  };
}

export function evaluate(cases: EvalCase[], outputs: Record<string, TriageOutput>): {
  total: number;
  passed: number;
  averageScore: number;
  results: EvalResult[];
} {
  const results = cases.map(item => {
    const result = scoreTriage(outputs[item.id] || {}, item.expected);
    return { ...result, id: item.id };
  });
  const passed = results.filter(item => item.passed).length;
  const averageScore = results.length === 0
    ? 0
    : Math.round(results.reduce((sum, item) => sum + item.score, 0) / results.length);
  return { total: results.length, passed, averageScore, results };
}
