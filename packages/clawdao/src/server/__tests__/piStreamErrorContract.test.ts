/**
 * Pi 流式错误**原因**不得被丢弃（clawdao plan 065 Δ149）。
 *
 * ── 缺陷 ──────────────────────────────────────────────────────────────
 * `pi-runtime.ts` 在 `message_update` 的 `error` 成员上原来写的是：
 *
 *   const detail = typeof asstEvent?.error === 'string' && asstEvent.error
 *     ? asstEvent.error
 *     : extractText() || 'pi stream error';
 *
 * 而 vendor 自己的类型声明把契约写死了
 * （`pi-ai/dist/types.d.ts:340-343`）：
 *
 *   … `error` carrying the final AssistantMessage with
 *   `stopReason` "error" or "aborted" and `errorMessage`.
 *
 * `error` 装的是**整个 `AssistantMessage` 对象** ⇒ 那个 `typeof === 'string'`
 * **永远为假** ⇒ 每一次真正的失败原因都被丢掉，落到 `extractText()`
 * —— 而那是**这一轮已经流出来的半截回答**。
 *
 * ⇒ 界面上显示的是「❌ <模型刚写到一半的那段正文>」，
 *   什么都没流就失败时是「❌ pi stream error」。两种都不是用户能据此行动的话。
 *
 * ── 为什么这条承重 ────────────────────────────────────────────────────
 * ddn-hub 侧让服务端在流式失败时带上我们的错误码，**这一层必须把它取出来**，
 * 否则那个码永远活不到客户端的 `classifyGatewayError` ⇒
 * 整条「码 → 中文引导」链路断在这里。本文件钉住的就是这一段。
 *
 * ⚠️⚠️ Δ153 更正了本文件原先写死的那句**来源描述**：
 *   它写的是「Δ148 发 `finish_reason: upstream_error` ⇒ SDK 产出
 *   `errorMessage = "Provider finish_reason: upstream_error"`」。
 *   **那个因果链是错的**：网关同时还发了 `error` 信封，而 OpenAI SDK
 *   看到 `error` 字段就抢先抛错，`mapStopReason` 根本没机会跑 ——
 *   那个字符串**一次都不会被产出**。
 *   真跑一遍的证据见 `gatewayErrorCodeSeam.test.ts`（那一跳此前从未被测过）。
 *   ⇒ 下面所有夹具的 `errorMessage` 一律用**真值**
 *   `AI 对话失败（upstream_error）`，不再用一个「看起来合理但产不出来」的值。
 *
 * ── 守卫的形状 ───────────────────────────────────────────────────────
 * 全部**跑真身**（直接调 `mapEvent`），不做源码扫描。
 * ⚠️ 但跑真身只能验「透传」，**验不了「来源」** ——
 *   夹具里喂什么值它就传什么值。来源那一半由 `gatewayErrorCodeSeam.test.ts`
 *   跑真解析器负责。**两半都要有人验，缺一半就是假绿。**
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mapEvent } from '../pi-runtime';

const require_ = createRequire(import.meta.url);

/**
 * ⚠️ v1.0.33 / plan 072 —— 守卫读的 vendor 类型声明**必须来自未被裁剪的
 * 那一份**。
 *
 * sidecar 的 `deps/node_modules` 是**生产打包用的精简树**：
 * `setup-embedded-services.cjs` 的 `cleanServiceDeps()` 会把里面**所有**
 * `*.d.ts` / `*.js.map` 删掉（Windows NSIS 的文件数上限缓解，见该脚本
 * §"pruned N build-only files"）。⇒ 直接 `require_.resolve` 拿到的
 * `dist/types.d.ts` **在打包后不存在**，这条守卫恒红（2026-10-14 裁剪
 * 逻辑上线后一直如此）。
 *
 * ⇒ 改读**工作区根**的那一份：它是 yarn 装的、**不裁剪**，而且
 * `apps/desktop/package.json` 与 sidecar 的 `package.json` 把 pi 包**钉在
 * 同一个版本**上（plan 072 B1 之后两侧都是 1.3.0）⇒ 守卫钉住的仍然是
 * sidecar 真正在跑的那份 vendor 声明。
 *
 * 版本一致性由下面那条守卫单独钉住 —— 两份一旦漂移，这里会红。
 */
function findWorkspaceRoot(from: string): string {
  let dir = from;
  for (let i = 0; i < 12; i++) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        const parsed = JSON.parse(readFileSync(pkg, 'utf8')) as { workspaces?: unknown };
        if (parsed.workspaces) return dir;
      } catch {
        /* 继续往上找 */
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('找不到工作区根（带 workspaces 的 package.json）');
}

const WORKSPACE_ROOT = findWorkspaceRoot(dirname(fileURLToPath(import.meta.url)));
const PI_AI_PKG = require_.resolve('@earendil-works/pi-ai/package.json', {
  paths: [WORKSPACE_ROOT],
});
const TYPES_DTS = join(dirname(PI_AI_PKG), 'dist', 'types.d.ts');
/** sidecar 自己 vendor 的那一份（**被裁剪**）—— 用来比对版本。 */
const PI_AI_PKG_SIDECAR = require_.resolve('@earendil-works/pi-ai/package.json');

/** 造一条真实形状的 SDK 流式错误事件。 */
function streamErrorEvent(error: unknown) {
  return {
    type: 'message_update',
    assistantMessageEvent: { type: 'error', error },
  } as never;
}

/**
 * 取 `payload.error` 的**唯一**入口。
 *
 * `AgentEvent['payload']` 的静态类型是 `{}`（宽到能装所有事件形状），
 * 直接对 `mapped.payload` 取 `error` 属性会让 tsc 报
 * `Property 'error' does not exist on type '{}'`。
 * ⚠️ 这不是「基线里已有的错误」—— 本仓 sidecar 的 tsc 基线是 **24** 条，
 * 新测试文件**必须零错误**，否则等于往基线上加债。
 * 统一走这个口，全文件只在一处做类型断言。
 */
function errText(mapped: { payload?: unknown }): string {
  return String((mapped.payload as { error?: unknown } | undefined)?.error ?? '');
}

describe('Δ149 流式错误的原因不得被丢弃', () => {
  test('⚠️ 破坏点：payload.error 必须是 SDK 的 errorMessage（真实原因）', () => {
    // ⚠️⚠️ Δ153 更正了这个夹具的**值**。
    //
    // 原来写的是 `'Provider finish_reason: upstream_error'`，注释说
    // 「ddn-hub Δ148 发的 finish_reason 就是我们的码」。
    // **那个值是错的**，而且本文件**一直是绿的** ——
    // 因为它只验证「`extractAssistantStreamError` 原样透传 `errorMessage`」，
    // 喂什么值它就传什么值，**从不校验那个值是不是真的会出现**。
    //
    // 真跑一遍 pi-ai 解析器才发现（见 `gatewayErrorCodeSeam.test.ts`）：
    // OpenAI SDK 看到 chunk 里的 `error` 字段就**抢先抛错**，
    // `mapStopReason` 根本没机会读 `finish_reason` ⇒ 那个字符串
    // **一次都不会被产出**。真实值是网关 `error.message` 的内容。
    //
    // ⭐ 教训：**桩里出现、而生产路径上不可能出现的东西，是最隐蔽的一种假绿。**
    //   本条断言验证的是「透传」，不是「来源」——
    //   两者都得有人验，而「来源」那一半此前没人验。
    const mapped = mapEvent(streamErrorEvent({
      stopReason: 'error',
      // ddn-hub Δ153 之后，网关把码放进 `error.message`（Pi SDK 只往上报这一个字段）
      errorMessage: 'AI 对话失败（upstream_error）',
    }));

    expect(mapped.type).toBe('error');
    expect(errText(mapped)).toBe('AI 对话失败（upstream_error）');
  });

  test('⚠️ 破坏点：错误事件不得把**整坨消息 JSON** 当成原因（更不能夹带消息内容）', () => {
    // ⭐ 变异 M5 实测出的一处**我自己的空断言**：第一版我写的是
    // 「先流一段正文再失败，断言不返回半截回答」——
    // 但 `mapEvent` 是**逐事件的纯函数**，`extractText()` 看不到上一次调用的
    // 任何东西 ⇒ 那条前提根本不成立，在缺陷版本上照样绿。
    //
    // 查 `extractText()`（`pi-runtime.ts:447-452`）才发现真实机制：
    // 它兜底走的是 `JSON.stringify(event)` —— 即**整个事件**，
    // 而 SDK 的 `error` 成员是 `AssistantMessage`，**里面带着 content**。
    // ⇒ 缺陷的真实形态不是「原因被丢弃」，而是：
    //    **原因被埋进一坨 JSON，消息内容也被一起端了出来。**
    const PARTIAL = '好的，我来帮你分析这个问题：';
    const mapped = mapEvent(streamErrorEvent({
      role: 'assistant',
      stopReason: 'error',
      errorMessage: 'Provider finish_reason: upstream_error',
      // 真实的 AssistantMessage 形状：已经流出来的正文在 content 里
      content: [{ type: 'text', text: PARTIAL }],
    }));

    const text = errText(mapped);
    expect(text.startsWith('{'), `错误原因是一坨 JSON，不是人话：${text.slice(0, 120)}…`).toBe(false);
    expect(text).not.toContain(PARTIAL);
    expect(text).not.toContain('"content"');
  });

  test('破坏点：没有 errorMessage 时退回 stopReason，再退回固定文案', () => {
    const withStopReason = mapEvent(streamErrorEvent({ stopReason: 'aborted' }));
    expect(errText(withStopReason)).toBe('aborted');

    // 全空 ⇒ 固定中文文案。**不是** `pi stream error` 这种内部英文常量，
    // 更不是一坨 JSON：界面是中文的，兜底文案也必须是用户读得懂的。
    const empty = mapEvent(streamErrorEvent({}));
    expect(errText(empty)).toBe('AI 对话失败');
  });

  test('防御性：字符串形态的 error 仍被接受（别的 SDK 路径可能给字符串）', () => {
    const mapped = mapEvent(streamErrorEvent('something went wrong'));
    expect(errText(mapped)).toBe('something went wrong');
  });

  test('⭐ 闭环：错误原因**就是**带码的那句话，客户端码表才认得出', () => {
    // ⚠️⚠️ Δ153 更正了这条的**因果描述**——原来写的推断链是错的：
    //   「网关发 `finish_reason: 'upstream_error'` ⇒ SDK 的 `mapStopReason`
    //    default 分支产出 `Provider finish_reason: upstream_error`」。
    //
    // 真跑一遍才知道：**网关同时还发了 `error` 信封，而 OpenAI SDK 看到
    // `error` 字段就抢先抛错**，`mapStopReason` 根本没机会跑 ⇒
    // 那个字符串一次都不会被产出。真值是网关 `error.message` 的内容，
    // 所以 Δ153 把码挪进了 `message`。
    // （证据见 `gatewayErrorCodeSeam.test.ts` —— 那一跳此前从未被跑过。）
    //
    // 客户端 `classifyGatewayError` 正是**靠消息里的码字符串**做匹配
    // （`llmSetupPrompt.ts` 的 `GATEWAY_ERROR_REASONS`），
    // 而 `useCeoChat.ts:562-567` 已经接好了 `GATEWAY_BUBBLE_COPY[reason]`。
    // ⇒ 这一条就是那三段之间的**接缝**：码必须活着穿过 sidecar。
    //
    // ⚠️ 这里用 `toBe` 而不是 `toContain`：缺陷版的 `JSON.stringify(event)`
    //   **也**包含 `upstream_error` ⇒ `toContain` 在缺陷版本上照样绿，
    //   等于没验。变异 M5 实测确认了这一点。
    const mapped = mapEvent(streamErrorEvent({
      stopReason: 'error',
      errorMessage: 'AI 对话失败（upstream_error）',
    }));
    expect(errText(mapped)).toBe('AI 对话失败（upstream_error）');
  });
});

describe('Δ149 契约守卫：vendor 自己的声明说 error 装的是对象', () => {
  test('⚠️ 防空抽：读不到 vendor 类型声明时干净失败（不是静默跳过）', () => {
    expect(existsSync(TYPES_DTS)).toBe(true);
  });

  test('⚠️ v1.0.33 plan072 —— 工作区根与 sidecar vendor 的 pi-ai 必须同版本', () => {
    // 守卫读的是**工作区根**那份未裁剪的声明；sidecar 跑的是自己 vendor
    // 的那一份。两份一旦漂移，这条守卫就钉住了「不是 sidecar 在跑的那个
    // vendor」的契约 ⇒ 假绿。
    const root = JSON.parse(readFileSync(PI_AI_PKG, 'utf8')) as { version?: string };
    const sidecar = JSON.parse(readFileSync(PI_AI_PKG_SIDECAR, 'utf8')) as { version?: string };
    expect(root.version).toBe(sidecar.version);
  });

  test('⚠️ 破坏点：`error` 成员携带的是带 errorMessage 的 AssistantMessage', () => {
    const dts = readFileSync(TYPES_DTS, 'utf8');

    // ① `error` 事件的 `error` 成员**类型**是 `AssistantMessage`
    //
    // ⚠️ v1.0.33 / plan 072：这条断言原来匹配的是**文档措辞**
    // （`error carrying the final AssistantMessage …`）。pi-ai 1.3.0 把那句
    // 注释重写了（同一个契约，换了个说法）⇒ 措辞匹配直接变红，而**契约
    // 本身没变**。
    //
    // ⇒ 改成**形状匹配**：盯住「`type: "error"` 那个分支里 `error` 成员的
    // 类型就是 `AssistantMessage`」—— 措辞怎么改都不影响，vendor 真要把
    // `error` 改成别的类型时它必红。
    expect(dts).toMatch(/type:\s*"error"[\s\S]{0,400}?error:\s*AssistantMessage/);

    // ② `AssistantMessage` 真的有这个可选字段
    expect(dts).toMatch(/errorMessage\?\s*:\s*string/);

    // ⇒ 原来那句 `typeof asstEvent.error === 'string'` 的**前提根本不成立**。
    //   这条断言是为了让下一个人不必重新推导一遍。
  });
});
