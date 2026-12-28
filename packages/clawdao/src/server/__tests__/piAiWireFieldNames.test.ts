/**
 * Δ225 —— 钉住 pi-ai 真正发到线上的 `maxTokens` 字段名。
 *
 * ── 为什么需要它（这不是「重复测一遍」） ────────────────────────────────
 * Δ224 查出一处**四跳链条上唯一无人钉住**的一跳：
 *   ① 客户端→sidecar 驼峰（有测试）→ ② sidecar→pi-ai 驼峰（有测试）
 *   → ③ **pi-ai→出网 wire：零测试** → ④ 网关只读蛇形（有测试，但只覆盖蛇形）
 * 若 ③ 发的也是驼峰，官方网关会**静默忽略** `max_tokens`
 * （受影响的正是「用户配置的输出上限」与「`context length` 减半重试」）。
 *
 * ── 本轮的取证结论（已定案） ──────────────────────────────────────────
 * `pi-ai/dist/api/openai-completions.js:468-473`：
 *     if (compat.maxTokensField === "max_tokens") params.max_tokens = ...;
 *     else                                        params.max_completion_tokens = ...;
 * ⇒ **两个分支都是蛇形**，而网关 `toInternalRequest:251-252` **两个都读**
 * ⇒ ⭐ 结论**对走哪条分支不敏感**（比「恰好是某个名字」强一档）。
 *
 * ── 为什么还要钉 ──────────────────────────────────────────────────────
 * 上面的事实住在**第三方 dist** 里。pi-ai 一次升级就能把它改掉，
 * 而症状是**静默的**：所有测试照样全绿，官方网关只是悄悄不再理会 max_tokens。
 * 钉住它，升级那天会红 ⇒ 有人去查，而不是等到用户报「输出总是被截短」。
 *
 * ⭐ **能力边界（必读）**：本守卫只证明**这两个字面量存在于当前这份 dist**。
 *   它**不**证明：某个具体 baseUrl 走哪条分支（那是 `useMaxTokens` 决定的，
 *   由 baseUrl/provider 名动态算出，见 dist `:1032`）、也不证明 ddn-hub 服务端
 *   会怎么处理它们（那是另一个仓的事，由那边自己的测试负责）。
 *
 * 运行：`bun test src/__tests__/piAiWireFieldNames.test.ts`（在 agent-server 根目录）
 * 变异验证用：`CLAWDAO_PIAI_OPENAI_JS=<改过的副本路径> bun test …`
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ⭐ plan 076 S1.1 + plan 191：核心主程序现在**不在** yarn workspaces 里
//   （yarn 会顺着 `node_modules` 符号链接剪掉 `deps/node_modules`），
//   依赖由 `yarn setup:sidecar` 装进 `deps/node_modules` 并经
//   `packages/clawdao/node_modules` 符号链接解析。pi-ai 也可能被其它 workspace
//   带到**仓库根**的 node_modules ⇒ 硬编码 `../../node_modules` 不可靠
//   （实测：hoist 后那条路径指向 `packages/clawdao/src/node_modules`，
//   根本不存在 ⇒ 守卫「读不到被测对象」直接红，而不是静默通过）。
//   ⇒ 用**包解析**（走 pi-ai 的 exports 映射 "./api/*"），与安装布局无关。
const DIST_JS =
  process.env.CLAWDAO_PIAI_OPENAI_JS ||
  // `import.meta.resolve` 返回 **file:// URL**，不是路径 ⇒ 要转一道。
  fileURLToPath(import.meta.resolve('@earendil-works/pi-ai/api/openai-completions'));

describe('Δ225 · pi-ai 出网的 maxTokens 字段名是蛇形', () => {
  test('防空抽：dist 文件真的在（读不到被测对象必须响亮失败，不能静默通过）', () => {
    expect(
      existsSync(DIST_JS),
      `找不到 pi-ai 的 openai-completions 实现：${DIST_JS}\n` +
        `读不到被测对象时本守卫会「全绿」而实际什么都没查。`,
    ).toBe(true);
  });

  test('两个分支都写蛇形：max_tokens 与 max_completion_tokens', () => {
    const src = readFileSync(DIST_JS, 'utf-8');
    // 剥注释再匹配，否则注释里提到字段名会造出假命中
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    expect(
      /params\.max_tokens\s*=/.test(code),
      'pi-ai 不再写 params.max_tokens —— 与网关的读取口径脱钩了，需重查',
    ).toBe(true);
    expect(
      /params\.max_completion_tokens\s*=/.test(code),
      'pi-ai 不再写 params.max_completion_tokens —— 同上',
    ).toBe(true);
  });

  test('两个字段名都在同一个 if/else 里成对出现（防止只钉住一半）', () => {
    const src = readFileSync(DIST_JS, 'utf-8');
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    // 两个赋值必须出现在同一段连续代码里（dist 里它们相隔不到 5 行）
    const a = code.indexOf('params.max_tokens =');
    const b = code.indexOf('params.max_completion_tokens =');
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(-1);
    expect(
      Math.abs(a - b),
      `两个赋值相距 ${Math.abs(a - b)} 字符 —— 结构变了（不再是一组 if/else），需重查`,
    ).toBeLessThan(400);
  });
});
