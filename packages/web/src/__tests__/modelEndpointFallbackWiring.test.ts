/**
 * modelEndpointFallbackWiring.test.ts —— 模型端点兜底的**逐跳连线**守卫
 *
 * v1.0.36 —— 真实事故：员工/定时任务解析出了 binding.api / binding.baseUrl，
 * 但 `taskQueue.slice.ts` 的 payload 只取了 provider/name，
 * `employeeAdapter.ts` 的局部类型也没有这两个字段 ⇒
 * sidecar 的 `resolvePinnedModel` Path 2（合成兜底）永远不可达。
 *
 * ⚠️ 只靠行为测试守不住：adapter 内部的两处断点是**类型层**的，
 *    加字段时漏掉、或未来重构时删掉，行为测试照样绿。
 *    ⇒ 这里按仓库惯例（`fallbackFieldsWiring.test.ts`）做静态逐跳守卫。
 *
 * 判据设计：每段都**锚定到具体代码块窗口**再断言，不做全文件 toMatch ——
 * 否则别处出现同名变量会让守卫恒绿（ABAB 教训见 fallbackFieldsWiring.test.ts:76-88）。
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (rel: string) => readFileSync(resolve(__dirname, rel), 'utf-8');

/** 剥注释：避免注释里提到的字段名造成假绿（保留 URL 里的 `//`）。 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

/** 从锚点起切一段窗口；找不到锚点直接失败。 */
function windowFrom(src: string, anchor: string, length: number): string {
  const i = src.indexOf(anchor);
  expect(i, `源码里找不到锚点：${anchor}`).toBeGreaterThan(-1);
  return src.slice(i, i + length);
}

const TASK_QUEUE = stripComments(read('../store/slices/taskQueue.slice.ts'));
const ADAPTER = stripComments(read('../services/adapters/employeeAdapter.ts'));
const AGENT_SERVER = stripComments(read('../services/adapters/agent-server.ts'));
const EMPLOYEE_LLM = stripComments(read('../services/llm/employeeLlm.ts'));

describe('模型端点兜底逐跳接通（api/baseUrl → modelApi/modelBaseUrl）', () => {
  it('① 解析层产出 binding.api / binding.baseUrl', () => {
    const binding = windowFrom(EMPLOYEE_LLM, 'interface EmployeeLlmBinding', 700);
    expect(binding).toMatch(/api\?:\s*string/);
    expect(binding).toMatch(/baseUrl\?:\s*string/);
  });

  it('② ⭐⭐ 派工 payload 的 binding 窗口内四个字段必须同时在场', () => {
    // 锚定在 llmResolution.binding 那段（全文件匹配会假绿：别处也有 modelProvider）。
    const payload = windowFrom(TASK_QUEUE, 'llmResolution.binding\n      ? {', 700);
    expect(payload).toMatch(/modelProvider:/);
    expect(payload).toMatch(/modelName:/);
    expect(payload, 'api 没进 payload ⇒ sidecar Path 2 不可达').toMatch(/modelApi:/);
    expect(payload, 'baseUrl 没进 payload ⇒ sidecar Path 2 不可达').toMatch(/modelBaseUrl:/);
  });

  it('③ CreateSessionDeps 声明四个字段', () => {
    const deps = windowFrom(ADAPTER, 'interface CreateSessionDeps', 2200);
    expect(deps).toMatch(/modelProvider\?:\s*string/);
    expect(deps).toMatch(/modelName\?:\s*string/);
    expect(deps).toMatch(/modelApi\?:\s*string/);
    expect(deps).toMatch(/modelBaseUrl\?:\s*string/);
  });

  it('④ execute() 的 payload 局部类型与窄化取值都要有四个字段', () => {
    const local = windowFrom(ADAPTER, 'const payload = (task.payload ?? {}) as {', 2000);
    expect(local).toMatch(/modelProvider\?:\s*string/);
    expect(local).toMatch(/modelName\?:\s*string/);
    expect(local).toMatch(/modelApi\?:\s*string/);
    expect(local).toMatch(/modelBaseUrl\?:\s*string/);
    // 类型声明之外还必须真的取出来（只声明不取值 = 空转）
    expect(local).toMatch(/const modelApi =/);
    expect(local).toMatch(/const modelBaseUrl =/);
  });

  it('⑤ createEmployeeSession 调用点四个字段都要传下去', () => {
    const call = windowFrom(ADAPTER, 'session = await createEmployeeSession({', 900);
    expect(call).toMatch(/\bmodelProvider,/);
    expect(call).toMatch(/\bmodelName,/);
    expect(call).toMatch(/\bmodelApi,/);
    expect(call).toMatch(/\bmodelBaseUrl,/);
  });

  it('⑥ agent-server 的选项类型与 POST body 都要带两个兜底字段', () => {
    const opts = windowFrom(AGENT_SERVER, 'interface CreateAgentServerSessionOptions', 2600);
    expect(opts).toMatch(/modelApi\?:\s*string/);
    expect(opts).toMatch(/modelBaseUrl\?:\s*string/);
    const body = windowFrom(AGENT_SERVER, 'const promptBody = JSON.stringify({', 2600);
    expect(body).toMatch(/modelApi/);
    expect(body).toMatch(/modelBaseUrl/);
  });
});
