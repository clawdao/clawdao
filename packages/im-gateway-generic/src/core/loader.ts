/**
 * v1.0.29 — Adapter loader.
 *
 * Dynamically imports `adapters/<platform>.js` and returns a
 * `PlatformAdapter` v2 instance, auto-wrapping v1 adapters in
 * `LegacyV1Adapter` so the rest of the sidecar speaks only v2.
 *
 * Detection: a v2 adapter has `parseInbound` + `sendOneShot` +
 * `start` + `stop` methods. A v1 adapter has `parseWebhook` +
 * `sendReply` + `name` (string). Both adapters are valid here —
 * the loader auto-shims v1 → v2.
 *
 * v2 vs v1 migration plan:
 *   - W2: wechat-work migrated (only wechat-work uses WS +
 *     5s ACK timeout semantics; the v1.0.29 3 bugs only
 *     affected this platform). Detected as v2.
 *   - W4-7: each of the other 8 platforms is migrated to v2
 *     one wave at a time (plan 042). As each migration lands,
 *     the loader returns the v2 instance directly and the
 *     LegacyV1Adapter wrap is no longer needed for that
 *     platform.
 *   - W7 end: LegacyV1Adapter + this loader's v1 branch are
 *     removed. v2 is the only path.
 */

import type { PlatformAdapter } from './adapter.js';
import { LegacyV1Adapter } from './legacyV1Shim.js';
import { stubAdapter } from './adapter.js';

/** V1 contract — narrow (just the methods the loader probes). */
interface V1Candidate {
  name: string;
  validate(config: Record<string, unknown>): boolean;
  init(config: Record<string, unknown>): Promise<{ success: boolean; error?: string; webhookPath?: string }>;
  parseWebhook(req: unknown): Promise<unknown>;
  sendReply(
    config: Record<string, unknown>,
    conversationId: string,
    content: string,
    options?: Record<string, unknown>,
  ): Promise<boolean>;
  sendStreamReply?: (
    config: Record<string, unknown>,
    conversationId: string,
    streamId: string,
    content: string,
    finish: boolean,
  ) => Promise<boolean>;
  startPolling?: (
    config: Record<string, unknown>,
    onMessage: (msg: unknown) => void,
    onError?: (err: { errcode: number; errmsg: string; phase: 'auth' | 'protocol' }) => void,
  ) => Promise<() => void>;
}

function isV2(candidate: unknown): candidate is PlatformAdapter {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    typeof (candidate as { parseInbound?: unknown }).parseInbound === 'function' &&
    typeof (candidate as { sendOneShot?: unknown }).sendOneShot === 'function' &&
    typeof (candidate as { start?: unknown }).start === 'function' &&
    typeof (candidate as { stop?: unknown }).stop === 'function'
  );
}

function isV1(candidate: unknown): candidate is V1Candidate {
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    typeof (candidate as { parseWebhook?: unknown }).parseWebhook === 'function' &&
    typeof (candidate as { sendReply?: unknown }).sendReply === 'function' &&
    typeof (candidate as { name?: unknown }).name === 'string'
  );
}

// Exported for unit tests. The runtime detection path uses
// these predicates to decide between direct v2 use / shim wrap /
// stub fallback. Tests verify each branch independently.
//
// ⭐ v1.0.34 plan 096 W3 — `ADAPTER_MODULES` 也一并导出：守卫要能断言
// 「每个已实现的适配器都在注册表里」，而不是只断言"加载某个平台成功"。
// ⚠️ 必须声明在 `ADAPTER_MODULES` **之后** —— `const` 有 TDZ，
//    提前引用会直接抛 ReferenceError。
export const __testing = { isV2, isV1 };

/** Adapter module shape — the loader only cares about `default`. */
type AdapterModule = { default?: unknown };

/**
 * ⭐⭐ v1.0.34 plan 096 W3 — **静态**适配器注册表。
 *
 * 每个平台用**字面量** specifier（`import('../adapters/feishu.js')`），
 * 而不是计算型的 `import(\`../adapters/${platform}.js\`)`。
 *
 * **为什么必须改**：计算型 specifier **无法被静态分析** ⇒ 打包器
 * （esbuild，生产 sidecar 走自包含 bundle）**不会把任何适配器打进产物**
 * ⇒ 运行时每个平台都报
 * `Cannot find module '../adapters/feishu.js'` 并静默退化成 stub。
 * plan 096 §1 L2 在隔离目录实测复现过这个坑。
 *
 * 附带收益：
 *   ① 平台清单**显式化**（新增平台必须在这里登记，漏登记 = 静默 stub）；
 *   ② 不再有「Did you run 'npm run build' after adding the adapter?」
 *      这种依赖构建顺序的魔法路径。
 *
 * ⚠️ 未登记的平台一律走 stub（与旧行为一致：文件不存在 ⇒ stub）。
 */
const ADAPTER_MODULES: Record<string, () => Promise<AdapterModule>> = {
  dingtalk: () => import('../adapters/dingtalk.js'),
  discord: () => import('../adapters/discord.js'),
  feishu: () => import('../adapters/feishu.js'),
  onebot: () => import('../adapters/onebot.js'),
  qq: () => import('../adapters/qq.js'),
  telegram: () => import('../adapters/telegram.js'),
  twitter: () => import('../adapters/twitter.js'),
  'wechat-work': () => import('../adapters/wechat-work.js'),
  wechat: () => import('../adapters/wechat.js'),
};

// ⭐ v1.0.34 plan 096 W3 — 注册表也交给守卫用（见下方 `__testing`）。
//    放在声明之后，避免 `const` 的 TDZ。
export const __adapterModules = ADAPTER_MODULES;

/** Load a platform adapter module and return it as a v2
 *  `PlatformAdapter`. Falls back to `stubAdapter` on load failure.
 *
 *  ⚠️ v1.0.34 plan 096 W3 — 平台 → 适配器的映射改成**静态注册表**
 *  （见 `ADAPTER_MODULES`）。旧实现用计算型动态 import
 *  `../adapters/${platform}.js`，打包时会被整段丢掉 ⇒ 生产 bundle
 *  里没有适配器。 */
export async function loadAdapter(platform: string): Promise<PlatformAdapter> {
  const loader = ADAPTER_MODULES[platform];
  if (!loader) {
    // eslint-disable-next-line no-console
    console.error(
      `[IMGateway] ❌ No adapter registered for platform: ${platform} — ` +
        `known platforms: ${Object.keys(ADAPTER_MODULES).join(', ')}`,
    );
    return stubAdapter;
  }

  let mod: AdapterModule;
  try {
    mod = await loader();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(
      `[IMGateway] ❌ Failed to load adapter for platform: ${platform} — ${(err as Error).message}`,
    );
    return stubAdapter;
  }

  // v1 sidecar convention: `mod.default` is the adapter.
  // v2 modules can also export `default` (wechat-work v2 does).
  // We probe `mod.default` first; if it's a v2 instance, use
  // it directly. If it's a v1 object, wrap in LegacyV1Adapter.
  const candidate: unknown = mod.default ?? null;

  if (candidate && isV2(candidate)) {
    // eslint-disable-next-line no-console
    console.log(
      `[IMGateway] ✅ Loaded v2 adapter: ${candidate.name} (stream=${candidate.capabilities.streamUpgrade})`,
    );
    return candidate as PlatformAdapter;
  }

  if (candidate && isV1(candidate)) {
    // eslint-disable-next-line no-console
    console.log(
      `[IMGateway] ↻ Loaded v1 adapter: ${candidate.name} — wrapping in LegacyV1Adapter (plan 042 will migrate)`,
    );
    return new LegacyV1Adapter(candidate as unknown as ConstructorParameters<typeof LegacyV1Adapter>[0]);
  }

  // eslint-disable-next-line no-console
  console.warn(`[IMGateway] ⚠️ Adapter module loaded but no recognized default export — using stub`);
  return stubAdapter;
}
