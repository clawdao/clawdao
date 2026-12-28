/**
 * 官方 MCP 清单（`packages/web/src/data/mcpRegistry.json`）的结构守卫。
 *
 * 为什么要守：这份 JSON 是**编译进前端**的硬编码清单（没有远程更新通道），
 * 改坏了只能靠发版 ⇒ 加一条「形状必须与其它 npx 条目一致」的守卫，
 * 比等到用户点「安装」才发现字段名写错强。
 *
 * v1.0.37 —— 新增 `limschain`（亿检链）条目。
 */
import { describe, it, expect } from 'vitest';

import registry from '../../../data/mcpRegistry.json';
// ⭐ v1.0.39 / plan 172 W3 —— 工具数的**镜像常量**（真值在上游包的 TOOL_NAMES）。
//   ⭐ 守卫**不许写死数字** ⇒ 断言只引用这个常量。
import { LIMSCHAIN_MCP_TOOL_COUNT } from '../limschainListing';

interface RegistryEntry {
  id: string;
  name: string;
  name_zh?: string;
  icon?: string;
  description: string;
  description_zh?: string;
  description_en?: string;
  category: string;
  transportType: string;
  command?: string;
  defaultArgs?: string[];
  url?: string;
  authType: string;
  requiredEnvKeys: string[];
  optionalEnvKeys: string[];
  type: string;
  enabled: boolean;
  isDefault?: boolean;
  /** v1.0.37 —— 命令解析不到时的回落策略（"self" = sidecar 自带运行时）。 */
  runtimeFallback?: string;
}

const servers = registry.servers as unknown as RegistryEntry[];

describe('官方 MCP 清单', () => {
  it('每个条目都有 id / name / 描述 / 分类 / 传输方式 / 认证方式', () => {
    for (const s of servers) {
      expect(s.id, 'id 不能为空').toBeTruthy();
      expect(s.name, `${s.id} 缺 name`).toBeTruthy();
      expect(s.description, `${s.id} 缺 description`).toBeTruthy();
      expect(s.description_zh, `${s.id} 缺 description_zh`).toBeTruthy();
      expect(s.description_en, `${s.id} 缺 description_en`).toBeTruthy();
      expect(s.category, `${s.id} 缺 category`).toBeTruthy();
      expect(['stdio', 'http', 'streamable_http']).toContain(s.transportType);
      expect(['none', 'api_key', 'oauth', 'bearer_token', 'http_header']).toContain(s.authType);
      expect(Array.isArray(s.requiredEnvKeys), `${s.id} 缺 requiredEnvKeys`).toBe(true);
      expect(Array.isArray(s.optionalEnvKeys), `${s.id} 缺 optionalEnvKeys`).toBe(true);
      expect(typeof s.enabled, `${s.id} 缺 enabled`).toBe('boolean');
    }
  });

  it('id 唯一', () => {
    const ids = servers.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  /**
   * ⭐ 「默认」必须**唯一**（2026-11-29 用户截图反馈）。
   *
   * 事故现场：清单里**两条** `isDefault: true`（`minimax-mcp-js` + `limschain`）
   * ⇒ 「能力中心 → MCP」列表里两张卡片都挂「默认」徽标，
   * 而顶部横幅又写死指向 minimax ⇒ 用户看到的默认与真实默认对不上。
   *
   * 现在 `isDefault` 的语义是「**首次启动的种子**」（用户可在详情里改），
   * 所以清单里最多只能有一条 —— 多了就又变成「谁是默认说不清」。
   */
  it('isDefault 最多一条（默认是单选，不许两条都挂「默认」徽标）', () => {
    const defaults = servers.filter((s) => s.isDefault);
    expect(
      defaults.length,
      `清单里有 ${defaults.length} 条 isDefault：${defaults.map((s) => s.id).join(', ')}`
        + ' ⇒ 列表里会有多张「默认」徽标',
    ).toBeLessThanOrEqual(1);
  });

  it('limschain（亿检链）：卡片显示名就是「亿检链MCP」，且它是清单种子默认', () => {
    const lims = servers.find((s) => s.id === 'limschain');
    expect(lims, '官方清单里没有 limschain 条目').toBeDefined();
    expect(lims!.name_zh, '卡片标题就是它 ⇒ 必须与用户看到的一致').toBe('亿检链MCP');
    expect(lims!.isDefault, 'limschain 应当是清单里的种子默认').toBe(true);
  });

  it('stdio 条目必须有 command + defaultArgs', () => {
    for (const s of servers.filter((x) => x.transportType === 'stdio')) {
      expect(s.command, `${s.id} 缺 command`).toBeTruthy();
      expect(Array.isArray(s.defaultArgs), `${s.id} 缺 defaultArgs`).toBe(true);
    }
  });

  it('limschain（亿检链）：bun 拉起（免 Node）+ 只需一项必填凭证', () => {
    const lims = servers.find((s) => s.id === 'limschain');
    expect(lims, '官方清单里没有 limschain 条目').toBeDefined();
    expect(lims!.transportType).toBe('stdio');
    // v1.0.37 —— **免 Node 路线**：不再用 npx（要求用户机器上有 Node），
    // 改用 sidecar 自带的 bun 跑 npm 包（`bun x --bun <pkg>`）。
    expect(lims!.command).toBe('bun');
    expect(lims!.defaultArgs).toEqual(['x', '--bun', '@clawdao/limschain-mcp']);
    // PATH 上没有 bun 时 ⇒ 回落到 sidecar 自带运行时（.app 内置 bun）。
    expect(lims!.runtimeFallback).toBe('self');
    expect(lims!.authType).toBe('api_key');
    // 关键：**只填一项**就能用 —— limschain_api_key 必填（plan 159 用户级令牌，
    // 不绑组织，一张跨全部所属组织）。组织由 select_tenant 对话内选择；
    // limschain_dao_id 在 MCP 显式模式下被忽略 ⇒ 不再出现在可选键里。
    expect(lims!.requiredEnvKeys).toEqual(['limschain_api_key']);
    expect(lims!.optionalEnvKeys).not.toContain('limschain_dao_id');
    expect(lims!.optionalEnvKeys).toContain('limschain_base_url');
    expect(lims!.type).toBe('system');
    expect(lims!.enabled).toBe(false);
  });

  /**
   * ⚠️ 这份 JSON 是 MCP 包 `mcp-listing.json` 的**跨仓拷贝**（两份必须逐字一致）。
   * 拷贝手抖最常见的形态是「只改了三种语言里的一种」⇒ 用户在不同界面看到
   * 不同的工具数承诺。这里钉住「三语必须声明同一个数字」。
   *
   * 真正的「数字对不对」由 MCP 包自己守（它的 `tests/official-listing.test.mjs`
   * 把描述里的数字与 `TOOL_NAMES.length` 对齐）；本仓没有那个源码，
   * 跨仓那一半靠 `scripts/verify-listing-sync.mjs` 人工/CI 跑一次。
   */
  it('limschain：三种语言的描述声明同一个工具数', () => {
    const lims = servers.find((s) => s.id === 'limschain');
    expect(lims, '官方清单里没有 limschain 条目').toBeDefined();

    const zh = lims!.description!.match(/（(\d+)\s*个 MCP 工具）/);
    const zhExplicit = lims!.description_zh!.match(/（(\d+)\s*个 MCP 工具）/);
    const en = lims!.description_en!.match(/\((\d+)\s*MCP tools\)/);

    expect(zh, `description 里解析不出工具数：${lims!.description}`).not.toBeNull();
    expect(zhExplicit, `description_zh 里解析不出工具数：${lims!.description_zh}`).not.toBeNull();
    expect(en, `description_en 里解析不出工具数：${lims!.description_en}`).not.toBeNull();

    expect(Number(zhExplicit![1]), 'description_zh 与 description 的工具数不一致').toBe(Number(zh![1]));
    expect(Number(en![1]), 'description_en 与 description 的工具数不一致').toBe(Number(zh![1]));
    expect(Number(zh![1])).toBeGreaterThan(0);
  });

  /**
   * ⭐ v1.0.39 / plan 172 W3 —— 描述里的工具数必须与**镜像常量**一致。
   *
   * 背景：这份 JSON 是 MCP 包 `mcp-listing.json` 的**跨仓拷贝**；
   * 上游 v0.9.0 把工具数从 16 改成 21（plan 169 §7.2）⇒ 本仓的拷贝还写着 16
   * ⇒ 用户在能力中心看到的是过期数字。
   *
   * ⚠️ 断言里**不写死数字**（量具纪律）⇒ 只引用 {@link LIMSCHAIN_MCP_TOOL_COUNT}。
   */
  it('limschain：描述里的工具数与镜像常量一致', () => {
    const lims = servers.find((s) => s.id === 'limschain');
    expect(lims, '官方清单里没有 limschain 条目').toBeDefined();

    const zh = lims!.description!.match(/（(\d+)\s*个 MCP 工具）/);
    const en = lims!.description_en!.match(/\((\d+)\s*MCP tools\)/);
    expect(zh, `description 里解析不出工具数：${lims!.description}`).not.toBeNull();
    expect(en, `description_en 里解析不出工具数：${lims!.description_en}`).not.toBeNull();

    expect(
      Number(zh![1]),
      'limschain 描述里的工具数与镜像常量不一致（上游改了工具数？两处都要改）',
    ).toBe(LIMSCHAIN_MCP_TOOL_COUNT);
    expect(Number(en![1]), 'limschain 英文描述里的工具数与镜像常量不一致').toBe(
      LIMSCHAIN_MCP_TOOL_COUNT,
    );
  });
});
