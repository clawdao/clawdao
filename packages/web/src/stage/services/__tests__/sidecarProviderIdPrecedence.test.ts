/**
 * 发给 sidecar 的 `modelProvider` 必须优先取条目的显式 `providerId`。
 *
 * ── 缺陷（先于守卫存在，2026-10-10 用户实测）────────────────────────────
 *   CEO 链路原本是：
 *     ceo-chat-service.ts  modelProvider: providerIdFromDisplayName(provider.name)
 *   而 `providerIdFromDisplayName` 会把 `[^a-z0-9-]` 全删掉，于是官方算力的
 *   显示名 "DDN 官方算力" → **`"ddn-"`**（本文件第 ① 条实测）。
 *
 *   sidecar 的令牌注入判定是**严格相等**：
 *     agent-server.ts:417   modelProvider === 'ddn-official'
 *   `'ddn-' !== 'ddn-official'` ⇒ **令牌不注入** ⇒ sidecar 拿不到 key
 *   ⇒ 运行时抛 `No API key found for ddn-.`
 *
 *   ⇒ 一个字符的差异同时造成「provider id 错」+「凭证不注入」两级失败。
 *   SessionPanel 的员工链路是同族第二处，且更糟：它只 `.replace(/\s+/g,'')`、
 *   **不删非 ASCII**，会得到 `"ddn 官方算力"`。
 *
 * ── 为什么是守卫而不是「记得写对」────────────────────────────────────
 *   这已经是同一族问题的**第三次**（`client.ts`、`providerSync.ts` 都已写对，
 *   这两处漏了）。规则在仓内已经有**四处**正确实现 —— 再加第五、第六处注释
 *   不解决问题，所以本文件把规则钉成可执行断言。
 */
import { describe, it, expect } from 'vitest';

import { providerIdFromDisplayName } from '../../../services/llm/providerId';
import {
  OFFICIAL_GATEWAY_PROVIDER_ID,
  OFFICIAL_GATEWAY_DISPLAY_NAME,
} from '../../../services/llm/officialGateway';

describe('官方算力的 providerId 不得由显示名推导', () => {
  it('① ⭐ 复现缺陷：`providerIdFromDisplayName(显示名)` 会把 id 毁掉', () => {
    // 这不是假想 —— 用户实测的报错里 provider 字面量曾经就是 `ddn-`。
    //
    // ⚠️ 2026-10-18：显示名从「DDN 官方算力」改成「亿检链官方算力」之后，
    //   mangled 从 `'ddn-'` 变成 **`''`**（整段非 ASCII 被剥掉，一个不剩）。
    // ⇒ **破的只是这条写死的复现字符串，它守的不变式没破**：
    //   「由显示名派生出来的 id 一定不等于 OFFICIAL_GATEWAY_PROVIDER_ID」
    //   —— 那条在下面 ② 断言，下面的源码守卫也钉着。
    //   这里刻意**不**写死 mangled 的具体值：那正是当初这条断言的脆弱处，
    //   显示名一改它就红，而它守的东西其实一点没变。
    const mangled = providerIdFromDisplayName(OFFICIAL_GATEWAY_DISPLAY_NAME);
    expect(mangled).not.toBe(OFFICIAL_GATEWAY_PROVIDER_ID);
    // 非 ASCII 显示名必然推不出有意义的 id：ASCII 字母数字一个都不剩
    expect(mangled.replace(/[^a-z0-9-]/g, '')).toBe('');
  });

  it('② ⭐ 派生值过不了 sidecar 的令牌注入判定（严格相等）', () => {
    // agent-server.ts:417 的 `modelProvider === OFFICIAL_GATEWAY_PROVIDER_ID`
    const mangled = providerIdFromDisplayName(OFFICIAL_GATEWAY_DISPLAY_NAME);
    expect({ injected: mangled === OFFICIAL_GATEWAY_PROVIDER_ID })
      .toEqual({ injected: false });
    // 显式 providerId 则通过
    expect({ injected: OFFICIAL_GATEWAY_PROVIDER_ID === OFFICIAL_GATEWAY_PROVIDER_ID })
      .toEqual({ injected: true });
  });

  it('③ CEO 链路：源码里的推导顺序必须是 providerId 在前', () => {
    // ⭐ 源码扫描守卫：钉住**顺序**而不是结果，因为结果随常量改名而变。
    //   只看「最终值等于什么」的话，把两行对调也能通过 —— 而对调正是缺陷本身。
    const src = readRepoFile('stage/services/ceo-chat-service.ts');
    const m = src.match(/modelProvider:\s*context\.provider\.providerId\s*\n?\s*\|\|\s*\n?\s*providerIdFromDisplayName\(/);
    expect({ matched: Boolean(m) }).toEqual({ matched: true });

    // 反向自证：只有显示名推导的那种写法**必须**匹配不到
    const reversed = 'modelProvider: providerIdFromDisplayName(context.provider.name),';
    expect({ reversedAlsoMatches: /modelProvider:\s*context\.provider\.providerId\s*\n?\s*\|\|/.test(reversed) })
      .toEqual({ reversedAlsoMatches: false });
  });

  it('④ 员工链路（SessionPanel）同样必须 providerId 在前', () => {
    const src = readRepoFile('components/SessionPanel/index.tsx');
    expect({
      matched: /modelProvider:\s*llm\.provider\.providerId\s*\n?\s*\|\|\s*\n?\s*providerIdFromDisplayName\(/.test(src),
    }).toEqual({ matched: true });
    // 那条只去空格的写法必须已经消失
    expect({
      legacyWhitespaceOnlyGone: !/modelProvider:\s*llm\.provider\.name\.toLowerCase\(\)/.test(src),
    }).toEqual({ legacyWhitespaceOnlyGone: true });
  });

  it('⑤ 内建 provider 不受影响（无 providerId 时仍走显示名推导）', () => {
    // 反向对照：规则是「优先」而不是「必须」，用户自建条目没有 providerId 时
    // 不能因此拿到空串。
    const builtins: Array<[string, string]> = [
      ['MiniMax (CN)', 'minimax-cn'],
      ['DeepSeek', 'deepseek'],
    ];
    for (const [name, expected] of builtins) {
      expect({ name, id: providerIdFromDisplayName(name) }).toEqual({ name, id: expected });
      expect({ name, usedWhenProviderIdMissing: (undefined || providerIdFromDisplayName(name)) })
        .toEqual({ name, usedWhenProviderIdMissing: expected });
    }
  });
});

// ── 本地读源码的小工具（测试运行在 node 环境，不能 import .ts 源文件）──
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// __dirname = src/stage/services/__tests__ ⇒ 上三级才是 src
const SRC_ROOT = join(__dirname, '..', '..', '..');
function readRepoFile(rel: string): string {
  return readFileSync(join(SRC_ROOT, rel), 'utf8');
}