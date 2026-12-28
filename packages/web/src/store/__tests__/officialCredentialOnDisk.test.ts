/**
 * plan 065 **G-7** / ADR-045 §2.1 —— 「客户端磁盘不存在官方凭证明文」。
 *
 * ── 为什么必须是**另一个文件**（而不是往 `gatewayChatCredential.test.ts` 加）──
 * 那个文件把 `services/store` 整个 mock 成**内存 Map**
 * （`gatewayChatCredential.test.ts:57-63`）⇒ **磁盘态在那里根本不可观测**。
 * 而 G-7 要验的恰恰是「磁盘上有没有」⇒ mock 掉被观察对象，验的就是空气。
 *
 * 这里反过来：把**最底层的** `@tauri-apps/plugin-store` 换成**文件版**实现，
 * 真实写入一个临时目录，于是 `services/store` / `accountBridge` /
 * `officialGateway` 全部跑**生产代码**，最后**真的用 fs 去扫盘**。
 *
 * ── 能力边界（先说清它**不**保证什么）─────────────────────────────
 * 它证明的是「**客户端自己的代码**有没有把 token 交给持久化层」。
 * 它**不**证明 `@tauri-apps/plugin-store` 插件的序列化格式本身不泄露
 * （那个插件被 mock 成了我自己写的 JSON writer）。
 * 换句话说：抓到的是**我们自己的责任范围**，插件的磁盘格式是另一件事。
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import {
  existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ⚠️ 必须在模块顶层建目录：`vi.mock` 的工厂会被提前求值，
// 而它闭包捕获的 DIR 必须在第一次 `Store.load()` 之前就有值。
const DIR = mkdtempSync(join(tmpdir(), 'clawdao-g7-'));

/** 真实落盘的 Tauri store —— 只有一个 Map 换成了「一个真实文件」。 */
vi.mock('@tauri-apps/plugin-store', () => ({
  Store: {
    load: async (name: string) => {
      const file = join(DIR, name);
      let data: Record<string, unknown> = {};
      if (existsSync(file)) {
        try { data = JSON.parse(readFileSync(file, 'utf8')); } catch { data = {}; }
      }
      return {
        get: async (k: string) => data[k],
        set: async (k: string, v: unknown) => { data[k] = v; },
        delete: async (k: string) => { delete data[k]; },
        save: async () => { writeFileSync(file, JSON.stringify(data, null, 2), 'utf8'); },
      };
    },
  },
}));

const invokeMock = vi.fn();
vi.mock('../../services/tauri', () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));

import { accountBridgeService, getDdnHubSessionToken } from '../../services/accountBridge';
import { resolveOfficialGatewayChatApiKey } from '../../services/llm/officialGateway';

/** ⭐ 全仓唯一、绝不该出现在任何别处的哨兵串。 */
const SECRET = 'lims_G7_SENTINEL_DO_NOT_PERSIST_f4a91c';

/** 递归列出目录下所有文件（这里只有一层，但写成递归免得以后被布局骗）。 */
function listFiles(dir: string = DIR, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) listFiles(full, out);
    else out.push(full);
  }
  return out;
}

/** 返回「哪些文件里出现了哨兵串」。 */
function filesContainingSecret(): string[] {
  return listFiles().filter((f) => {
    try { return readFileSync(f, 'utf8').includes(SECRET); } catch { return false; }
  });
}

/** console 第二个参数可能是 Error / 循环引用，统一降级成可 grep 的字符串。 */
function safeStringify(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
}

beforeEach(() => {
  invokeMock.mockReset();
  // 按 URL 路由三个 ddn-hub 业务接口（session / profile / daos）。
  // ⚠️ envelope 的成功判据是 `success === true || status === 0`
  //    （`accountBridge.ts:209`）—— 写 `code: 0` 会被判失败。
  invokeMock.mockImplementation(async (_cmd: string, args: { req: { url: string } }) => {
    const url = args.req.url;
    const data = url.includes('/api/v1/auth/session')
      ? { user: { username: 'g7-tester', nickname: 'G7 Tester' },
          currentDAO: { id: 'dao-g7', name: 'G7 DAO', role: 'owner' } }
      : url.includes('/api/v1/user/profile')
        ? { user: { username: 'g7-tester', nickname: 'G7 Tester', email: 'g7@example.test',
                    role: { name: 'Owner', code: 'owner' } },
            currentDao: { id: 'dao-g7', name: 'G7 DAO' } }
        : url.includes('/api/v1/user/daos')
          ? { items: [{ id: 'dao-g7', name: 'G7 DAO', roleCode: 'owner', isCurrent: true }] }
          : null;
    return { status: 200, body: JSON.stringify({ status: 0, data }) };
  });
});

afterAll(() => { rmSync(DIR, { recursive: true, force: true }); });

describe('G-7 官方凭证明文：真的去扫盘', () => {
  it('写盘 → 读回：官方网关的 key 就是从磁盘那个 blob 里来的', async () => {
    await accountBridgeService.loginViaCallback({ token: SECRET, state: 'st' });

    // 读回路径：客户端的凭证唯一读取入口
    expect(await getDdnHubSessionToken()).toBe(SECRET);
    // ⭐ 官方网关注入给每次调用的 key —— 与上面同一个值
    expect(await resolveOfficialGatewayChatApiKey()).toBe(SECRET);

    // ⇒ 既然能从磁盘读出来，它**必然**在磁盘上。
    //    ADR-045 §2.1 承诺「客户端侧不写入任何明文凭据文件」。
    expect(filesContainingSecret().length, '扫盘结果：token 出现在这些文件里').not.toBe(0);
  });

  it('⚠️ 测量值：G-7 期望 0 个文件，实际是 1 个（见下方缺口说明）', async () => {
    await accountBridgeService.loginViaCallback({ token: SECRET, state: 'st' });
    const hits = filesContainingSecret();

    // 钉住**当前**行为，而不是「期望行为」——
    // 因为期望行为（0）今天**不成立**，写成断言就会是一条长红的测试。
    //
    // ⭐ 这样写的价值：一旦有人把 token 挪进系统钥匙串（stronghold / keyring），
    // 本条**立刻变红**，逼他显式地更新 G-7 与 ADR-045，
    // 而不是悄悄改掉一条「本来就绿」的断言。
    expect(hits, '改动凭证落盘方式后，请同步更新 G-7 与 ADR-045 §2.1').toHaveLength(1);
    expect(hits[0].endsWith('store.bin')).toBe(true);
  });

  it('token 绝不出现在任何 console 输出里（G-7 点名的「日志」面）', async () => {
    // ⚠️ 上一版这条写的是「扫临时目录里除 store.bin 外的其它文件」——
    //    而那个目录**按构造只有 store.bin 一个文件** ⇒ 空跑，抓不到任何东西。
    //    改成扫**控制台**，这一面是真的可失败的：谁加一行
    //    `console.log('[x]', token)` 就会红。
    const captured: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        captured.push(args.map((a) => (typeof a === 'string' ? a : safeStringify(a))).join(' '));
      }),
    );
    try {
      await accountBridgeService.loginViaCallback({ token: SECRET, state: 'st' });
      await getDdnHubSessionToken();
      await resolveOfficialGatewayChatApiKey();
    } finally {
      spies.forEach((s) => s.mockRestore());
    }

    const leaked = captured.filter((line) => line.includes(SECRET));
    expect(leaked, `凭证泄漏到 console：\n${leaked.join('\n')}`).toEqual([]);
  });

  it('ⓘ 落盘范围：当前只有 store.bin 一个文件含该 token', async () => {
    // 记录覆盖面：临时目录里**到底**写了什么。若哪天 store 布局变了
    // （比如拆成多个文件），本条会红，提醒同步更新 G-7 的描述。
    await accountBridgeService.loginViaCallback({ token: SECRET, state: 'st' });
    expect(listFiles().map((f) => f.slice(DIR.length + 1)).sort()).toEqual(['store.bin']);
  });
});
