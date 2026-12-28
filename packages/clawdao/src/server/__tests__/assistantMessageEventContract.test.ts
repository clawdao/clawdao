/**
 * Pi SDK `AssistantMessageEvent` 契约守卫 + `thinking_delta` 行为覆盖
 * （clawdao plan 065 Δ141）。
 *
 * ── 为什么要在 sidecar 再做一遍 ──────────────────────────────────────
 * Δ140 在 ddn-hub 侧查出了同一类缺陷：消费第三方**联合类型**时
 * 「写错一个成员名」完全静默 —— 不报错、不告警、任何现有测试都不变红。
 *
 * ⭐ 而**这个文件已经为同一类坑付过一次代价**：
 * `pi-runtime.ts` 紧邻的注释写着「The previous code expected a `content`
 * block shape that doesn't exist in the union, so EVERY streaming delta
 * silently fell through to `{ type: 'text', text: '' }` — explaining why
 * SSE "streamed" in name only」。当时修了 `text_delta`，
 * 但 `thinking_delta` **一条测试都没有**（全仓 grep 零命中）。
 *
 * ⇒ 守卫不是重复劳动：它把「记得核对联合成员名」变成**会自己红的东西**。
 *
 * ── 守卫的形状 ───────────────────────────────────────────────────────
 * 与 Δ140 同一形态：**直接读 vendor 自己的 `.d.ts`**，从
 * `AssistantMessageEvent` 联合类型里抽出全部 `type: "..."` 字面量，
 * 再断言本仓库写的每一个成员名都真属于该集合。
 * vendor 改成员名 ⇒ 这条先红，而不是让分支静默失效。
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { mapEvent } from '../pi-runtime';

const require_ = createRequire(import.meta.url);

/**
 * ⚠️ v1.0.33 / plan 072 —— vendor 的 `.d.ts` 必须从**工作区根**那份读。
 *
 * sidecar 的 `deps/node_modules` 是生产打包用的精简树：
 * `setup-embedded-services.cjs` 的 `cleanServiceDeps()` 会删掉里面**所有**
 * `*.d.ts` / `*.js.map`（Windows NSIS 文件数上限缓解）。
 * ⇒ `require_.resolve('@earendil-works/pi-ai/package.json')` 解析到的是
 * 那棵被裁过的树，`dist/*.d.ts` 全部不存在 ⇒ 这条守卫**读不到任何声明**，
 * 收集阶段就 ENOENT（症状是「1 error」而不是一条干净的断言失败）。
 *
 * ⇒ 改读工作区根那份（yarn 装的、**不裁剪**），并用 `paths` 显式指到根。
 * 两侧的 pi 版本由 `apps/desktop/package.json` 与 sidecar 的
 * `package.json` 钉在同一个版本上（plan 072 B1 之后都是 1.3.0）；
 * 一致性由 `piStreamErrorContract.test.ts` 里的版本守卫单独钉住。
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
// ⚠️ 必须走 fileURLToPath，**不能**用 `new URL(import.meta.url).pathname`（2026-10-14 修）：
//   file URL 的 pathname 在 Windows 上是 `/C:/repo/…`（带前导斜杠、正斜杠分隔），
//   `dirname()` 之后得到 `\C:\repo\…` ⇒ `SRC_PATH` 指向不存在的文件 ⇒ readFileSync 抛
//   ENOENT ⇒ 整个 suite 收集到 **0 个测试**。
//   同款修法已用于 check-no-mojibake / check-file-length / check-pi-types-imports
//   （plan 065 fix-07）；这里是 sidecar 侧的最后一处。
const SRC_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'pi-runtime.ts');

/** 从 vendor 类型声明里抽出 `AssistantMessageEvent` 的全部成员名。 */
function readSdkEventTypes(): string[] {
  const pkgDir = dirname(PI_AI_PKG);
  const pkg = JSON.parse(readFileSync(PI_AI_PKG, 'utf8'));
  const distDir = join(pkgDir, 'dist');

  // ⚠️ 第一版只读 `pkg.types` 指向的那一个文件（`dist/index.d.ts`），
  //   找不到锚点 —— 因为那是 **barrel**，联合类型在 `dist/types.d.ts` 里。
  //   症状是「自证用例直接 error」，而不是一条干净的断言失败。
  // ⇒ 改成**扫 dist 下的声明文件**，并把命中的文件名记进错误消息里。
  const candidates = readdirSync(distDir)
    .filter(f => f.endsWith('.d.ts'))
    .map(f => join(distDir, f));
  if (pkg.types) candidates.unshift(join(pkgDir, pkg.types));

  const anchorRe = /type AssistantMessageEvent\s*=/;
  let dts = '';
  let hit = '';
  for (const file of candidates) {
    const text = readFileSync(file, 'utf8');
    if (anchorRe.test(text)) { dts = text; hit = file; break; }
  }
  expect(hit, '在 pi-ai 的 dist 声明文件里找不到 AssistantMessageEvent —— vendor 改了布局？'
    + `（已扫 ${candidates.length} 个 .d.ts）。本文件的解析逻辑需要跟着改，`
    + '否则下面所有断言都会变成空断言').not.toBe('');

  const anchor = dts.search(anchorRe);
  const union = dts.slice(anchor, anchor + 4000);
  const seen: string[] = [];
  for (const m of union.matchAll(/type:\s*"([a-z_]+)"/g)) {
    if (!seen.includes(m[1])) seen.push(m[1]);
  }
  return seen;
}

/**
 * 从本仓库源码里抽出所有被判断过的 `assistantMessageEvent.type === "..."`。
 *
 * ⭐⭐ 字符类**必须含数字**。第一版写成 `[a-z_]+`，而变异 P2 用的成员名是
 * `thinking_delta_v2` —— `[a-z_]+` 匹配到 `thinking_delta_v` 就停了，
 * 后面不是引号 ⇒ 整条**根本没被抽出来** ⇒
 * 「本仓库写的每个成员名都必须真的存在」那条断言变成**空断言**，
 * 守卫在最需要它的场景下**恰好失效**。
 *
 * ⇒ 除了把 `0-9` 补进字符类，下面还加了一条**下溢检测**：
 *   抽取出的个数必须等于源码里 `=== '` 出现的总次数（去重后比），
 *   少一个就说明扫描器漏了，而不是「源码里本来就没有」。
 */
// ⭐ v1.0.35 —— 返回类型漏了 `strict`（函数实际返回 3 个字段）⇒ 类型在撒谎。
function readHandledEventTypes(): { types: string[]; rawOccurrences: number; strict: number } {
  const src = readFileSync(SRC_PATH, 'utf8');
  // 先数一遍「一共该抽几个」，用来检测**下溢**（少抽）。
  const rawOccurrences = (src.match(/asstEvent\??\.type\s*===\s*'/g) || []).length;
  const seen: string[] = [];
  let strict = 0;
  for (const m of src.matchAll(/asstEvent\??\.type\s*===\s*'([a-z0-9_]+)'/g)) {
    strict += 1;
    if (!seen.includes(m[1])) seen.push(m[1]);
  }
  // ⭐ 比的是 **strict**（含重复），不是去重后的 seen.length ——
  //   「去重数 == 出现次数」这个写法是错的（去重必然更小），
  //   它在本文件里只是**恰好**过：三个成员名互不相同。
  //   一旦有人写两处判断同一个成员名，它就会误报。
  return { types: seen, rawOccurrences, strict };
}

type RawEvent = { type: string; assistantMessageEvent?: Record<string, unknown> };
function raw(e: Partial<RawEvent>) {
  return e as unknown as Parameters<typeof mapEvent>[0];
}

describe('Pi SDK AssistantMessageEvent 契约（pi-runtime mapEvent）', () => {
  const sdkTypes = readSdkEventTypes();
  const { types: handled, rawOccurrences, strict: strictMatches } = readHandledEventTypes();

  test('⚠️ 自证：解析器真的抽出了东西（否则下面全是空断言）', () => {
    expect(sdkTypes.length, '抽出的成员数太少，解析逻辑八成坏了').toBeGreaterThanOrEqual(8);
    expect(sdkTypes).toContain('text_delta');
    expect(handled.length).toBeGreaterThanOrEqual(1);
  });

  test('⚠️ 自证：扫描器**没有下溢**（漏抽 = 守卫在关键时刻静默失效）', () => {
    // 这条是 Δ141 的 P2 变异逼出来的：字符类少写了 `0-9`，
    // 带数字的成员名整条漏掉 ⇒ 上面那条「每个成员名都必须存在」
    // 变成恒真。⇒ 必须能证明「抽出的 == 该抽的」。
    expect(
      strictMatches,
      `源码里有 ${rawOccurrences} 处成员名判断位点，只匹配上 ${strictMatches} 处`
      + ' ⇒ 字符类太窄，扫描器漏抽了，'
      + '「所有成员名都存在」那条就是空断言',
    ).toBe(rawOccurrences);
  });

  test('⚠️ 破坏点：本仓库写的每个成员名都必须真的存在于 Pi SDK', () => {
    // Δ141：注释里原本引用的 `types.d.ts:257/271` 已经指错了
    //（那两行是 `Usage` / `StopReason`）。行号引用会腐化，
    // 集合比对不会 —— 所以这里比的是**集合**而不是行号。
    const unknown = handled.filter(t => !sdkTypes.includes(t));
    expect(unknown, `pi-runtime.ts 判断了 Pi SDK 里不存在的成员名：${JSON.stringify(unknown)}`
      + `；真实集合 = ${JSON.stringify(sdkTypes)}`).toEqual([]);
  });

  test('⚠️ 破坏点：`error` 成员必须被显式处理', () => {
    // 兜底分支把「不认识的成员」统一变成 `{ type: 'text', text: '' }`。
    // 对 `error` 成员来说那是**语义反转**：一次失败被说成「这一轮没说话」。
    // 客户端收到空 text 与「还没开始说」**无法区分**。
    expect(sdkTypes).toContain('error');
    expect(handled, '`error` 成员没被处理：SDK 报错会变成一个空文本事件').toContain('error');
  });
});

describe('mapEvent — thinking_delta / error（Δ141 行为面）', () => {
  test('thinking_delta 走 thinking 通道，**不**混进正文', () => {
    const e = mapEvent(raw({
      type: 'message_update',
      assistantMessageEvent: { type: 'thinking_delta', delta: '先想想' },
    }));
    expect(e.type).toBe('thinking');
    expect((e.payload as { text: string }).text).toBe('先想想');
  });

  test('⚠️ SDK 的 error 成员必须变成 error 事件，不是空 text', () => {
    // 这条是本组的核心：**变异把 `error` 改回兜底分支时，红的就是它**。
    const e = mapEvent(raw({
      type: 'message_update',
      assistantMessageEvent: { type: 'error', error: 'vendor exploded' },
    }));
    expect(e.type).toBe('error');
    expect(String((e.payload as { error?: unknown }).error || '')).toContain('vendor exploded');
  });

  test('对照组：非 error 成员**不再**被说成「空 text」（081 的正名）', () => {
    // 若上一条恒真，这条不会失败；两条合起来才说明
    // 「error」与「其它成员」在修复前**确实**是同一个形状。
    //
    // ⭐ v1.0.34 / plan 081 —— **契约变了**：过去「还没说话」被表达成
    //   一帧正文为空串的 `text`（协议里那是「模型说了一个空字符串」⇒ 假信息），
    //   081 在**源头**正名 ⇒ 非正文成员一律**不是** text。
    //   ⇒ 这条从「空 text」改写成「**没有**空 text 这个形状」。
    const e = mapEvent(raw({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_start' },
    }));
    expect(e.type).not.toBe('text');
    expect(
      (e.payload as { __plan081_lifecycle_marker?: unknown }).__plan081_lifecycle_marker,
      '生命周期标记必须带明确标记，不能是「长得像 text 的东西」',
    ).toBe(true);
  });

  test('非字符串 delta 不得被当成内容（text 与 thinking 两条都守）', () => {
    for (const type of ['text_delta', 'thinking_delta']) {
      const e = mapEvent(raw({
        type: 'message_update',
        assistantMessageEvent: { type, delta: { not: 'a string' } },
      }));
      // ⭐ v1.0.34 / plan 081 —— delta 不是字符串 ⇒ **不进正文通道**。
      //   （过去这里是「一帧空 text」⇒ 现在是生命周期静默桩。）
      expect(e.type, `${type} 拿到非字符串 delta 时不该进正文通道`).not.toBe('text');
      expect((e.payload as { text?: unknown }).text).toBeUndefined();
    }
  });
});
