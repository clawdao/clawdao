/**
 * services/marketplace/assetSnapshots.ts —— 构造**技能 / MCP** 的市场正文
 *
 * ⭐ v1.0.37 / plan 162：市场资产类型早就支持 `skill` 与 `mcp`
 *   （`ASSET_SPECS` 里有，装侧 `parseSkillSnapshot` / `parseMcpSnapshot` 也有），
 *   但**发布侧只构造了组织模板与员工模板两种正文**
 *   ⇒ 「发布我的技能 / 发布我的 MCP」没有正文可发。
 *
 * ## 契约的第一原则：**发的和装的是同一份**
 *
 * 本模块产出的正文，必须能被**既有的** `parseSkillSnapshot` / `parseMcpSnapshot`
 * 原样解析回来（守卫里就是这么断言的）⇒ 发布方与安装方不会各写一套格式。
 *
 * ## ⚠️ 凭证绝不出门
 *
 * MCP 正文只带 `requiredEnvKeys` / `optionalEnvKeys`（**键名**），
 * 永远不带值 —— 值只存在于用户本机的 `mcp_env::<id>` 里。
 */

import type { MarketplaceSnapshot } from './marketplaceTransfer';
import type { SkillPermission, SkillFile } from './skillImport';
import type { MCPServerConfig } from '../mcp/types';

// ---------------------------------------------------------------------------
// 技能（skill）
// ---------------------------------------------------------------------------

export interface SkillSnapshotInput {
  /** 技能的稳定 id（安装后落在 `~/.clawdao/skills/<id>/`） */
  id: string;
  /** 人类可读名（不给就用 id） */
  name?: string;
  description?: string;
  /** 触发说明（正文里没有时用它兜底） */
  trigger?: string;
  /**
   * 声明的权限（`network` / `exec` / `read` / `write`）。
   *
   * ⚠️ **不能为空** —— 装侧的 `SkillPermissionDialog` 要求用户**逐项勾完**
   *   才能继续（`canConfirm = declared.length > 0 && ...`）
   *   ⇒ 声明为空 = 装的人**永远点不下去**。
   *   所以这里直接抛错，让发布方在发布前就知道要声明权限。
   */
  permissions: SkillPermission[];
  /** 完整文件清单（含 SKILL.md）；不给就用 `content` 包一份 */
  files?: SkillFile[];
  /** SKILL.md 正文（`files` 不给时用它） */
  content?: string;
}

/** 构造技能正文。 */
export function buildSkillSnapshot(input: SkillSnapshotInput): MarketplaceSnapshot {
  const id = (input.id || '').trim();
  if (!id) {
    throw new Error('技能没有 id，无法发布');
  }
  if (!Array.isArray(input.permissions) || input.permissions.length === 0) {
    throw new Error('发布技能必须声明至少一项权限 —— 否则安装方无法确认安装');
  }

  const files: SkillFile[] = Array.isArray(input.files) ? input.files : [];
  const hasSkillMd = files.some((f) => f.path === 'SKILL.md' && f.content.trim());
  const content = typeof input.content === 'string' ? input.content : '';

  if (!hasSkillMd && !content.trim()) {
    throw new Error('技能没有 SKILL.md 正文，无法发布');
  }

  return {
    snapshotVersion: '1.0',
    assetType: 'skill',
    name: input.name || id,
    payload: {
      id,
      name: input.name || id,
      description: input.description ?? '',
      trigger: input.trigger ?? '',
      permissions: input.permissions,
      // 给 files 就给 files（能带附属脚本）；只给 content 就走 content
      // （装侧会把它包成 SKILL.md）—— 两条路装侧都认。
      ...(files.length > 0
        ? { files: files.map((f) => ({ path: f.path, content: f.content })) }
        : { content }),
    },
  };
}

// ---------------------------------------------------------------------------
// MCP（mcp）
// ---------------------------------------------------------------------------

export interface McpSnapshotInput {
  /** 来自注册表的 MCP 配置 */
  server: MCPServerConfig;
  /** 覆盖显示名（默认取 `name_zh || name`） */
  name?: string;
  /** 工具数量（仅展示用） */
  toolCount?: number;
}

/**
 * 构造 MCP 正文。
 *
 * ⚠️ 只带 **key 名**，不带任何 key 的**值** —— 值留在用户本机。
 */
export function buildMcpSnapshot(input: McpSnapshotInput): MarketplaceSnapshot {
  const s = input.server;
  if (!s) {
    throw new Error('没有可发布的 MCP');
  }
  const name = input.name || s.name_zh || s.name;
  if (!name) {
    throw new Error('MCP 没有名称，无法发布');
  }
  if (!s.transportType) {
    throw new Error('MCP 没有传输类型，无法发布');
  }
  if (s.transportType === 'stdio' && !s.command?.trim()) {
    throw new Error('stdio 传输的 MCP 必须有 command');
  }
  if ((s.transportType === 'http' || s.transportType === 'streamable_http') && !s.url?.trim()) {
    throw new Error(`${s.transportType} 传输的 MCP 必须有 url`);
  }

  return {
    snapshotVersion: '1.0',
    assetType: 'mcp',
    name,
    payload: {
      id: s.id,
      name,
      description: s.description_zh || s.description || '',
      transportType: s.transportType,
      ...(s.command ? { command: s.command } : {}),
      ...(s.defaultArgs?.length ? { defaultArgs: s.defaultArgs } : {}),
      ...(s.url ? { url: s.url } : {}),
      authType: s.authType || 'none',
      // ⚠️ 只给键名
      requiredEnvKeys: s.requiredEnvKeys ?? [],
      optionalEnvKeys: s.optionalEnvKeys ?? [],
      ...(typeof input.toolCount === 'number' ? { toolCount: input.toolCount } : {}),
    },
  };
}
