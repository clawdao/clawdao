/**
 * assetSnapshots —— 「发的」和「装的」必须是同一份正文
 *
 * ⭐ v1.0.37 / plan 162：市场资产类型早就支持 `skill` / `mcp`，
 *   但发布侧只构造了组织模板与员工模板 ⇒ 「发布我的技能 / 发布我的 MCP」
 *   没有正文可发。本守卫钉住新构造器的**契约**：
 *
 *   1. `buildSkillSnapshot` 的产物能被**既有的** `parseSkillSnapshot` 原样解析回来；
 *   2. `buildMcpSnapshot` 的产物能被**既有的** `parseMcpSnapshot` 原样解析回来；
 *   3. 缺必填项时**抛错**（而不是产出一份装不上也装坏的正文）；
 *   4. **凭证不出门** —— 正文里只有 env 的键名，绝没有值。
 */
import { describe, it, expect } from 'vitest';
import { buildSkillSnapshot, buildMcpSnapshot } from '../assetSnapshots';
import { parseSkillSnapshot } from '../skillImport';
import { parseMcpSnapshot } from '../mcpImport';
import type { MCPServerConfig } from '../../mcp/types';

const sampleMcp = (over: Partial<MCPServerConfig> = {}): MCPServerConfig =>
  ({
    id: 'my-mcp',
    name: 'my-mcp',
    name_zh: '我的 MCP',
    description: 'desc',
    description_zh: '中文描述',
    category: 'enterprise',
    transportType: 'stdio',
    command: 'npx',
    defaultArgs: ['-y', 'some-server'],
    authType: 'api_key',
    requiredEnvKeys: ['MY_API_KEY'],
    optionalEnvKeys: ['MY_OPTIONAL'],
    enabled: true,
    ...over,
  }) as MCPServerConfig;

describe('buildSkillSnapshot —— 技能正文', () => {
  it('⭐ 产物能被既有的 parseSkillSnapshot 原样解析回来', () => {
    const snap = buildSkillSnapshot({
      id: 'my-skill',
      name: '我的技能',
      description: '一句话描述',
      permissions: ['read', 'network'],
      content: '---\nname: my-skill\n---\n\n正文',
    });

    expect(snap.assetType).toBe('skill');
    expect(snap.snapshotVersion).toBe('1.0');

    const parsed = parseSkillSnapshot(snap);
    expect(parsed.ok, parsed.ok ? '' : JSON.stringify(parsed.problems)).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.asset.id).toBe('my-skill');
    expect(parsed.asset.name).toBe('我的技能');
    expect(parsed.asset.description).toBe('一句话描述');
    expect(parsed.asset.permissions).toEqual(['read', 'network']);
    expect(parsed.asset.files[0].path).toBe('SKILL.md');
    expect(parsed.asset.files[0].content).toContain('正文');
  });

  it('⭐ 带 files 清单时也能原样解析回来（SKILL.md 必须在里面）', () => {
    const snap = buildSkillSnapshot({
      id: 'my-skill',
      permissions: ['read'],
      files: [
        { path: 'SKILL.md', content: '# 技能正文' },
        { path: 'scripts/run.py', content: 'print(1)' },
      ],
    });
    const parsed = parseSkillSnapshot(snap);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.asset.files.map((f) => f.path)).toEqual(['SKILL.md', 'scripts/run.py']);
  });

  it('⭐ 权限为空必须抛错 —— 否则装方永远点不下去（canConfirm 要求至少一项）', () => {
    expect(() =>
      buildSkillSnapshot({ id: 'my-skill', permissions: [], content: 'x' }),
    ).toThrow(/权限/);
  });

  it('⭐ 没有 SKILL.md 正文必须抛错（装出来会是个空技能）', () => {
    expect(() => buildSkillSnapshot({ id: 'my-skill', permissions: ['read'] })).toThrow(/SKILL\.md/);
  });

  it('⭐ id 为空必须抛错', () => {
    expect(() =>
      buildSkillSnapshot({ id: '  ', permissions: ['read'], content: 'x' }),
    ).toThrow(/id/);
  });
});

describe('buildMcpSnapshot —— MCP 正文', () => {
  it('⭐ 产物能被既有的 parseMcpSnapshot 原样解析回来', () => {
    const snap = buildMcpSnapshot({ server: sampleMcp(), toolCount: 16 });

    expect(snap.assetType).toBe('mcp');

    const parsed = parseMcpSnapshot(snap);
    expect(parsed.ok, parsed.ok ? '' : JSON.stringify(parsed.problems)).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.asset.id).toBe('my-mcp');
    expect(parsed.asset.name).toBe('我的 MCP');
    expect(parsed.asset.description).toBe('中文描述');
    expect(parsed.asset.transportType).toBe('stdio');
    expect(parsed.asset.command).toBe('npx');
    expect(parsed.asset.defaultArgs).toEqual(['-y', 'some-server']);
    expect(parsed.asset.authType).toBe('api_key');
    expect(parsed.asset.requiredEnvKeys).toEqual(['MY_API_KEY']);
    expect(parsed.asset.optionalEnvKeys).toEqual(['MY_OPTIONAL']);
    expect(parsed.asset.toolCount).toBe(16);
  });

  it('⭐ http 传输带 url 时也能原样解析回来', () => {
    const snap = buildMcpSnapshot({
      server: sampleMcp({
        transportType: 'http',
        command: undefined,
        url: 'https://api.example.com/mcp',
        authType: 'none',
      }),
    });
    const parsed = parseMcpSnapshot(snap);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.asset.url).toBe('https://api.example.com/mcp');
    expect(parsed.asset.authType).toBe('none');
  });

  it('⭐ ⭐ 凭证不出门：正文里只有 env 的**键名**，没有值', () => {
    const snap = buildMcpSnapshot({ server: sampleMcp() });
    const serialized = JSON.stringify(snap);

    // 键名必须在（安装方要知道要填哪个）
    expect(serialized).toContain('MY_API_KEY');
    // 值绝不能出现
    expect(serialized).not.toContain('sk-secret-value');
    expect(
      (snap.payload as Record<string, unknown>).requiredEnvKeys,
      'requiredEnvKeys 只能是键名数组',
    ).toEqual(['MY_API_KEY']);
  });

  it('⭐ stdio 缺 command 必须抛错（装完连不上）', () => {
    expect(() =>
      buildMcpSnapshot({ server: sampleMcp({ command: undefined }) }),
    ).toThrow(/command/);
  });

  it('⭐ http 缺 url 必须抛错', () => {
    expect(() =>
      buildMcpSnapshot({
        server: sampleMcp({ transportType: 'http', command: undefined, url: undefined }),
      }),
    ).toThrow(/url/);
  });
});
