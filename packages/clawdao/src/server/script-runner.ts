/**
 * scripts/pi-gateway/src/script-runner.ts — Pi-AI Programming Infrastructure
 *
 * Designed in docs/plans/v2/2.16-self-evolution/2026-06-13-004-memory-pi-ai-review.md
 *
 * Server-side script registry + executor. Exposed via the `/api/scripts/run`
 * endpoint registered in pi-gateway.ts. Each script is an ES module exporting
 * an `async function main(input)` that returns a JSON-serializable value.
 *
 * ## Adding a new script
 *
 * 1. Drop a `.mjs` file in `scripts/pi-gateway/src/scripts/`
 * 2. Register it in `SCRIPT_REGISTRY` below (lazy import — only loaded on first use)
 * 3. The renderer can now call `scriptRunner.run('<name>', input)`.
 *
 * ## Why lazy import
 *
 * Scripts can be slow to load (some may pull in LLM helper libs). Lazy import
 * keeps gateway boot fast and lets the bus start serving health/auth requests
 * immediately. The first invocation pays the import cost; subsequent runs
 * reuse the cached module.
 */

import { getAuthToken } from './auth';

type ScriptModule = { main: (input: Record<string, unknown>) => Promise<unknown> | unknown };
type Loader = () => Promise<ScriptModule>;

/**
 * 脚本回调本 gateway 自己的 `/api/llm/chat` 时用的内部令牌字段名。
 *
 * 为什么由 ScriptRunner 注入：该路由在 plan 076 补了 `authMiddleware`，而
 * 脚本是进程内调用（`fetch('http://127.0.0.1:5291/api/llm/chat')`），拿不到
 * 浏览器的 HttpOnly cookie ⇒ 每次都 401「Missing Authorization header」。
 * 注入发生在 `runScript()`（已通过 `/api/scripts/run` 的鉴权），调用方
 * 传的同名字段会被无条件覆盖，防止外部调用者伪造令牌。
 */
const INTERNAL_AUTH_FIELD = '__gatewayAuthToken';

const SCRIPT_REGISTRY: Record<string, Loader> = {
  // Memory v2 — Phase 1 M1.2
  'memory-extract': () => import('./scripts/memory-extract.mjs') as Promise<ScriptModule>,
  // Memory v2 — Phase 5 M5.1 (daily consolidator)
  'daily-consolidate': () => import('./scripts/daily-consolidate.mjs') as Promise<ScriptModule>,
  // Dreaming v1.0.28 — U4 REM 反思/日记 + U5 Deep 晋升重写
  'dreaming-reflect': () => import('./scripts/dreaming-reflect.mjs') as Promise<ScriptModule>,
  'dreaming-promote': () => import('./scripts/dreaming-promote.mjs') as Promise<ScriptModule>,
  // ⭐ v1.0.38 / plan 166 W2-6 —— 空间知识库 L4 AI 整理（只出提案，校验与入库在 commands/space-ai-organize.ts）
  'space-ai-organize': () => import('./scripts/space-ai-organize.mjs') as Promise<ScriptModule>,
  // ⭐ v1.0.38 / plan 166 W2-3 —— 空间知识库 L2 轻量分类（校验与入库在 commands/space-ai-classify.ts）
  'space-ai-classify': () => import('./scripts/space-ai-classify.mjs') as Promise<ScriptModule>,
  // Subsequent scripts will land here as Phase 3/1.7 ship:
  //   'org-sync':           () => import('./scripts/org-sync.mjs'),
  //   'kb-meta-extract':    () => import('./scripts/kb-meta-extract.mjs'),
  //   'memory-rerank':      () => import('./scripts/memory-rerank.mjs'),
};

const moduleCache = new Map<string, ScriptModule>();

export interface ScriptRunResult {
  success: boolean;
  data?: unknown;
  error?: string;
  durationMs: number;
}

export function listScripts(): string[] {
  return Object.keys(SCRIPT_REGISTRY);
}

export async function runScript(
  name: string,
  input: Record<string, unknown>,
  options: { timeoutMs?: number } = {},
): Promise<ScriptRunResult> {
  const start = Date.now();

  const loader = SCRIPT_REGISTRY[name];
  if (!loader) {
    return {
      success: false,
      error: `Unknown script: ${name}. Available: ${listScripts().join(', ')}`,
      durationMs: Date.now() - start,
    };
  }

  let mod = moduleCache.get(name);
  if (!mod) {
    try {
      mod = await loader();
      moduleCache.set(name, mod);
    } catch (err) {
      return {
        success: false,
        error: `Failed to load script "${name}": ${err instanceof Error ? err.message : String(err)}`,
        durationMs: Date.now() - start,
      };
    }
  }

  if (typeof mod.main !== 'function') {
    return {
      success: false,
      error: `Script "${name}" does not export a main(input) function`,
      durationMs: Date.now() - start,
    };
  }

  // 本地 LLM（ollama 27B）跑记忆合并/抽取实测 > 2min，后端默认 30s 会把
  // 脚本在推理中途砍断 ⇒ `Script timed out after 30000ms`。前端 scriptRunner
  // 会把自己的 timeoutMs 一起 POST 过来；这里是没传时的兜底，与前端对齐到
  // 5min。纯规则脚本毫秒级返回，不受影响。
  const timeoutMs = options.timeoutMs ?? 5 * 60_000;

  try {
    const scriptInput: Record<string, unknown> = {
      ...input,
      [INTERNAL_AUTH_FIELD]: getAuthToken(),
    };
    const result = await runWithTimeout(mod.main(scriptInput), timeoutMs);
    return {
      success: true,
      data: result,
      durationMs: Date.now() - start,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      success: false,
      error: message,
      durationMs: Date.now() - start,
    };
  }
}

async function runWithTimeout<T>(promise: Promise<T> | T, ms: number): Promise<T> {
  if (!(promise instanceof Promise)) return promise;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race<T>([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Script timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
