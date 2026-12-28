/**
 * MCP 注册表服务
 * 统一管理系统 MCP 和企业级 MCP
 */

import { localStore } from '../store';
import type {
  MCPServerConfig,
  MCPRegistry,
  MCPServerStatus,
  MCPType,
} from './types';
import systemMCPRegistry from '../../data/mcpRegistry.json';
import { applyMcpOverride, getMcpOverrideSync } from './overrides';
// ⭐ v1.0.39 / plan 172 W1-1 —— 用户自建 server 落进 sidecar 侧的用户清单。
import { upsertUserServerToSidecar, removeUserServerFromSidecar } from './userManifest';
// ⭐ v1.0.41 —— 清单的**回读**（手工 / CLI 写进清单的 server 也要在 UI 里看得见）。
import { fetchUserServersFromSidecar, toServerConfig } from './userManifest';

// 企业级 MCP 存储键
const ENTERPRISE_MCP_KEY = 'enterprise_mcp_servers';

// 预置企业级 MCP 服务器（来自企业产品矩阵）
const DEFAULT_ENTERPRISE_SERVERS: MCPServerConfig[] = [
  {
    id: 'enterprise-aiscreen',
    name: 'AIScreen',
    name_zh: 'AIScreen 爱录屏',
    name_en: 'AIScreen',
    description: 'AI 智能录屏助手。一键录制屏幕，AI 自动生成字幕、提取关键帧、生成摘要与教程文档，让知识分享更高效。',
    description_zh: 'AI 智能录屏，自动生成字幕、关键帧、摘要与教程文档',
    description_en: 'AI-powered screen recording with auto subtitles and summaries',
    category: 'enterprise',
    transportType: 'http',
    url: 'https://limschain.com/products/ai-screen',
    authType: 'api_key',
    requiredEnvKeys: ['AISCREEN_API_KEY'],
    optionalEnvKeys: [],
    type: 'enterprise',
    enabled: false,
  },
];

/**
 * 已下线的预置企业级 MCP（2026-10-09 owner 决策）。
 *
 * 这 3 个是产品矩阵里的占位壳，后端未完成，留在列表里只会让人以为能用。
 * 它们早已不在 DEFAULT_ENTERPRISE_SERVERS 中，但仍可能被写进过
 * localStore 的老数据 —— 默认种子只在存储为空时生效，光删定义对已装
 * 的客户端是零效果，所以这里在加载时按 id 做一次性剔除 + 回写。
 */
const RETIRED_ENTERPRISE_SERVER_IDS = new Set([
  'enterprise-juezhidao', // 觉知岛
  'enterprise-lims', // 亿检链 LIMS
  'enterprise-ddn', // 亿企链 DDN
]);

// MCP 运行时状态
const mcpRuntimeStatus: Map<string, MCPServerStatus> = new Map();

class MCPRegistryService {
  private systemServers: MCPServerConfig[] = [];
  private enterpriseServers: MCPServerConfig[] = [];
  /**
   * ⭐ v1.0.41 —— **只存在于 sidecar 用户清单**里的条目（例：CLI / 手工写的 OpenScreen）。
   *
   * 渲染侧 localStorage 里没有它们 ⇒ 以前列表里根本不存在。
   * 这里作为「企业 MCP」的一份**派生只读镜像**并进 `getEnterpriseServers()`；
   * 一旦用户对它做了编辑 / 开关 / 删除，就把它**收养**进 `enterpriseServers`
   * （`adoptSidecarServer`）⇒ 后面的写入路径（`updateEnterpriseServer` 等）照常工作。
   */
  private sidecarServers: MCPServerConfig[] = [];
  private initialized = false;

  /**
   * 初始化 MCP 注册表
   */
  async init(): Promise<void> {
    if (this.initialized) return;

    // 加载系统 MCP
    this.systemServers = (systemMCPRegistry as MCPRegistry).servers.map((server) => ({
      ...server,
      type: 'system' as MCPType,
    }));

    // 加载企业级 MCP
    await this.loadEnterpriseServers();

    this.initialized = true;
    console.log('[MCPRegistry] Initialized with', this.systemServers.length, 'system servers and', this.enterpriseServers.length, 'enterprise servers');
  }

  /**
   * 加载企业级 MCP
   * 仅当 localStore 里**完全没有这个键**时才填充预置企业 MCP。
   * 用 `Array.isArray` 而不是 `length > 0` 判定：用户主动删空列表后存的是 `[]`，
   * 若按非空判定，下次启动会被当成新用户重新播种一遍默认项。
   */
  private async loadEnterpriseServers(): Promise<void> {
    try {
      const stored = await localStore.getItem<MCPServerConfig[]>(ENTERPRISE_MCP_KEY);
      if (Array.isArray(stored)) {
        // 剔除已下线的预置项（见 RETIRED_ENTERPRISE_SERVER_IDS）
        const kept = stored.filter((s) => !RETIRED_ENTERPRISE_SERVER_IDS.has(s.id));
        this.enterpriseServers = kept.map((server) => ({
          ...server,
          type: 'enterprise' as MCPType,
        }));
        if (kept.length !== stored.length) {
          console.log(
            '[MCPRegistry] Dropped retired default enterprise servers:',
            stored.length - kept.length
          );
          // 必须回写，否则每次启动都会从老数据里再读一遍
          await this.saveEnterpriseServers();
        }
      } else {
        // 首次启动：填充预置企业 MCP 并持久化
        this.enterpriseServers = DEFAULT_ENTERPRISE_SERVERS.map(s => ({
          ...s,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }));
        await this.saveEnterpriseServers();
        console.log('[MCPRegistry] Seeded default enterprise servers:', this.enterpriseServers.length);
      }
    } catch (error) {
      console.error('[MCPRegistry] Failed to load enterprise servers:', error);
      this.enterpriseServers = DEFAULT_ENTERPRISE_SERVERS.map(s => ({
        ...s,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }));
    }
  }

  /**
   * ⭐ v1.0.41 —— 从 sidecar 用户清单**回读**并合并。
   *
   * 只补「渲染侧不认识的 id」：systemServers / enterpriseServers 里已有的 id 一律以
   * 渲染侧那份为准（字段更全，含 override）。
   *
   * 失败（sidecar 未起 / 老版本没这条路由）⇒ 只记日志，**不抛**
   * ⇒ 界面回到 v1.0.40 的行为（只显示系统 + 本地自建）。
   */
  async syncFromSidecar(): Promise<void> {
    const res = await fetchUserServersFromSidecar();
    // ⚠️ 用 `'error' in res` 而不是 `!res.ok`：本包 `strict: false` ⇒ 布尔字面量
    //   判别联合**不缩窄**（TS2339）。
    if ('error' in res) {
      console.warn('[MCPRegistry] 读 sidecar 用户清单失败（不影响系统清单）:', res.error);
      return;
    }
    const known = new Set([
      ...this.systemServers.map((s) => s.id),
      ...this.enterpriseServers.map((s) => s.id),
    ]);
    this.sidecarServers = res.servers.filter((s) => !known.has(s.id)).map(toServerConfig);
    console.log('[MCPRegistry] 从 sidecar 清单补入', this.sidecarServers.length, '条用户自建 MCP');
  }

  /** 企业 MCP 的并集：渲染侧本地那份 + 只存在于清单的那份（同 id 以本地为准）。 */
  private mergedEnterprise(): MCPServerConfig[] {
    if (this.sidecarServers.length === 0) return this.enterpriseServers;
    const local = new Set(this.enterpriseServers.map((s) => s.id));
    return [
      ...this.enterpriseServers,
      ...this.sidecarServers.filter((s) => !local.has(s.id)),
    ];
  }

  /**
   * 把「只在 sidecar 清单里」的条目**收养**进 `enterpriseServers`（以便编辑 / 开关 / 删除）。
   *
   * @returns 它在 `enterpriseServers` 里的下标（本来就在 ⇒ 原下标；不在清单里 ⇒ -1）。
   */
  private adoptSidecarServer(id: string): number {
    const existing = this.enterpriseServers.findIndex((s) => s.id === id);
    if (existing !== -1) return existing;
    const idx = this.sidecarServers.findIndex((s) => s.id === id);
    if (idx === -1) return -1;
    this.enterpriseServers.push(this.sidecarServers[idx]);
    this.sidecarServers.splice(idx, 1);
    return this.enterpriseServers.length - 1;
  }

  /**
   * 保存企业级 MCP
   *
   * ⚠️ v1.0.39 / plan 172 W1-1：**不吞错**。
   *   以前这里 catch 掉只打日志 ⇒ 调用方以为存好了。
   *   现在失败会抛出去（外层有兜底：启动播种那条路径自己 try/catch）。
   */
  private async saveEnterpriseServers(): Promise<void> {
    try {
      await localStore.setItem(ENTERPRISE_MCP_KEY, this.enterpriseServers);
    } catch (error) {
      console.error('[MCPRegistry] Failed to save enterprise servers:', error);
      throw error;
    }
  }

  /**
   * 把某个 server 的 override 覆盖到清单条目上。
   *
   * ⚠️ 单一口径：所有对外读取口（列表 / 工具目录 / 详情弹窗 / 横幅）
   * **都必须**走这里，否则用户在表单里改的名字、命令、描述
   * 只在表单里看得到，列表上还是清单里的旧值 ⇒ 「改了像没改」。
   */
  private applyOverrides(servers: MCPServerConfig[]): MCPServerConfig[] {
    return servers.map((s) => applyMcpOverride(s, getMcpOverrideSync(s.id)));
  }

  /**
   * 获取所有 MCP 服务器
   */
  getAllServers(type?: MCPType): MCPServerConfig[] {
    // v1.0.10 round 7 — apply per-server overrides (command, args,
    // transport, authType, etc.) so the rest of the renderer (tool
    // catalog, MCP panel, sidebar) sees the user's edits to a system MCP.
    if (type === 'system') return this.applyOverrides(this.systemServers);
    if (type === 'enterprise') return this.applyOverrides(this.mergedEnterprise());
    return [
      ...this.applyOverrides(this.systemServers),
      ...this.applyOverrides(this.mergedEnterprise()),
    ];
  }

  /**
   * 获取系统 MCP 服务器
   */
  getSystemServers(): MCPServerConfig[] {
    // ⚠️ 2026-11-29：这里**必须**应用 override —— 否则用户改了显示名，
    // 列表卡片仍显示清单里的旧名（用户视角 = 「改了不生效、名称不一致」）。
    return this.applyOverrides(this.systemServers);
  }

  /**
   * 获取企业级 MCP 服务器
   */
  getEnterpriseServers(): MCPServerConfig[] {
    return this.applyOverrides(this.mergedEnterprise());
  }

  /**
   * 根据 ID 获取 MCP 服务器
   */
  getServerById(id: string): MCPServerConfig | undefined {
    return this.getAllServers().find((s) => s.id === id);
  }

  /**
   * 按分类获取 MCP 服务器
   */
  getServersByCategory(category: string): MCPServerConfig[] {
    return this.getAllServers().filter((s) => s.category === category);
  }

  /**
   * 获取启用的 MCP 服务器
   */
  getEnabledServers(type?: MCPType): MCPServerConfig[] {
    return this.getAllServers(type).filter((s) => s.enabled);
  }

  /**
   * 更新 MCP 服务器状态
   *
   * ⚠️ 必须改**底层 registry 条目**，不能改 `getServerById()` 返回的那个值。
   *
   * 原因（2026-11-28 实测踩到）：`getServerById()` → `getAllServers()` →
   * `applyMcpOverride()`，而 `applyMcpOverride` 对**有 override** 的条目返回
   * `{ ...base, ...override }` —— 一个**新对象**（没有 override 时才返回原对象）。
   * ⇒ 原写法改的是这个**临时副本**，底层 `systemServers` 里的 `enabled` 永远是 false
   *   ⇒ `getEnabledServers()` 把它滤掉
   *   ⇒ 症状：**用户改了命令/参数的系统 MCP，点「安装」后后端全装好了
   *     （sidecar 已注册 15 个工具、stdio 进程在跑），但能力列表里就是不显示**。
   *   （GitLab 之所以正常，只因它恰好没有 override。）
   */
  updateServerEnabled(id: string, enabled: boolean): void {
    const server =
      this.systemServers.find((s) => s.id === id) ??
      this.enterpriseServers[this.adoptSidecarServer(id)];
    if (!server) return;

    server.enabled = enabled;
    server.updatedAt = new Date().toISOString();

    // 如果是企业级 MCP，保存
    if (server.type === 'enterprise') {
      this.saveEnterpriseServers();
      // ⭐ v1.0.39 / plan 172 W1-1 —— 启用状态也要落进 sidecar 侧的用户清单
      //   （否则 sidecar 重启后这个 server 变回「未启用」⇒ 用户以为「我明明开过」）。
      //   ⚠️ 这个方法是 **同步** 的（既有调用方不 await）⇒ 这里只能「尽力而为 + 记日志」。
      void upsertUserServerToSidecar(server).catch((err) => {
        console.warn(
          '[MCPRegistry] 启用状态未能落进 sidecar 用户清单（下次编辑该 server 时会重试）：',
          err,
        );
      });
    }
  }

  /**
   * 添加企业级 MCP 服务器
   *
   * ⭐ v1.0.39 / plan 172 W1-1 —— **先落盘（sidecar），再存 localStorage**。
   *
   * 顺序理由（fail loud，2026-12-09 用户拍板 A）：
   *   · 清单写不进去 ⇒ 抛错 ⇒ **什么都没保存** ⇒ 用户重试即可；
   *   · 反过来（先存 localStorage）⇒ 清单写失败时 UI 显示「已启用」，
   *     而模型拿不到工具 ⇒ **又一份静默失效**。
   *
   * ⚠️ 用户清单**按 id 合并**（sidecar 侧实现）⇒ 其它自建 server 不受影响。
   */
  async addEnterpriseServer(server: Omit<MCPServerConfig, 'id' | 'type' | 'createdAt' | 'updatedAt'>): Promise<MCPServerConfig> {
    const newServer: MCPServerConfig = {
      ...server,
      id: `enterprise-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      type: 'enterprise',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    // ① 先写 sidecar 侧的用户清单（失败 ⇒ 抛错，什么都没存）。
    await upsertUserServerToSidecar(newServer);

    this.enterpriseServers.push(newServer);
    try {
      // ② 再存渲染侧（失败 ⇒ 把清单里的那条撤掉，避免「清单里有、界面里没有」）。
      await this.saveEnterpriseServers();
    } catch (err) {
      this.enterpriseServers.pop();
      try {
        await removeUserServerFromSidecar(newServer.id);
      } catch (rollbackErr) {
        console.error('[MCPRegistry] 回滚用户清单失败:', rollbackErr);
      }
      throw err;
    }

    return newServer;
  }

  /**
   * 更新企业级 MCP 服务器
   *
   * ⭐ v1.0.39 / plan 172 W1-1 —— 同样**先落盘（sidecar）**。
   */
  async updateEnterpriseServer(id: string, updates: Partial<MCPServerConfig>): Promise<MCPServerConfig | undefined> {
    // ⭐ v1.0.41 —— 只在清单里有的条目先收养（否则这里 index === -1 ⇒ 编辑静默不生效）。
    const index = this.adoptSidecarServer(id);
    if (index === -1) return undefined;

    const merged: MCPServerConfig = {
      ...this.enterpriseServers[index],
      ...updates,
      updatedAt: new Date().toISOString(),
    };

    await upsertUserServerToSidecar(merged);

    this.enterpriseServers[index] = merged;
    await this.saveEnterpriseServers();
    return merged;
  }

  /**
   * 删除企业级 MCP 服务器
   *
   * ⭐ v1.0.39 / plan 172 W1-1 —— **先从 sidecar 清单里删**。
   *   反过来的话：清单里还留着 ⇒ sidecar 重启后它又被拉起来
   *   ⇒ 「用户删了，server 还在跑」。
   */
  async deleteEnterpriseServer(id: string): Promise<boolean> {
    const index = this.adoptSidecarServer(id);
    if (index === -1) return false;

    await removeUserServerFromSidecar(id);

    this.enterpriseServers.splice(index, 1);
    await this.saveEnterpriseServers();
    return true;
  }

  /**
   * 获取 MCP 服务器状态
   */
  getServerStatus(serverId: string): MCPServerStatus {
    return mcpRuntimeStatus.get(serverId) || {
      serverId,
      enabled: this.getServerById(serverId)?.enabled || false,
      running: false,
    };
  }

  /**
   * 更新 MCP 服务器运行时状态
   */
  updateServerStatus(serverId: string, status: Partial<MCPServerStatus>): void {
    const current = this.getServerStatus(serverId);
    mcpRuntimeStatus.set(serverId, { ...current, ...status });
  }

  /**
   * 获取 MCP 运行时状态
   */
  getRuntimeStatuses(): Map<string, MCPServerStatus> {
    return mcpRuntimeStatus;
  }

  /**
   * 搜索 MCP 服务器
   */
  searchServers(query: string, type?: MCPType): MCPServerConfig[] {
    const lowerQuery = query.toLowerCase();
    return this.getAllServers(type).filter(
      (s) =>
        s.name.toLowerCase().includes(lowerQuery) ||
        s.name_zh?.toLowerCase().includes(lowerQuery) ||
        s.description.toLowerCase().includes(lowerQuery) ||
        s.description_zh?.toLowerCase().includes(lowerQuery)
    );
  }

  /**
   * 获取统计信息
   */
  getStats(): { systemCount: number; enterpriseCount: number; enabledCount: number } {
    const all = this.getAllServers();
    return {
      systemCount: this.systemServers.length,
      enterpriseCount: this.mergedEnterprise().length,
      enabledCount: all.filter((s) => s.enabled).length,
    };
  }
}

// 单例
export const mcpRegistry = new MCPRegistryService();