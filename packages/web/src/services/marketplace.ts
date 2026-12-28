/**
 * Agent 市场服务 — v1.0.0
 *
 * 提供远程 Registry 浏览、搜索、安装能力。
 * Registry 协议：基于 GitHub / 静态 CDN 的 Agent 索引。
 */

import yaml from 'js-yaml';
import type { AgentManifest } from './registryLoader';
import { demoRegistryIndex } from './marketplaceDemoRegistry';

export const DEFAULT_REGISTRY_URL =
  'https://raw.githubusercontent.com/clawdao/agent-marketplace/main/registry/index.json';

export interface MarketAgentEntry {
  id: string;
  name: string;
  displayName: string;
  version: string;
  description: string;
  author: string;
  tags: string[];
  icon?: string;
  manifestUrl: string;
  downloadUrl?: string;
  updatedAt: string;
  rating?: number;
  downloadCount?: number;
}

export interface MarketRegistryIndex {
  version: string;
  updatedAt: string;
  agents: MarketAgentEntry[];
  /** Whether this index is from the built-in demo registry */
  isDemo?: boolean;
}

export interface MarketSearchResult {
  entries: MarketAgentEntry[];
  total: number;
}

// ───────────────────────────────────────────────
// Registry 加载
// ───────────────────────────────────────────────

/**
 * 从远程 Registry 加载市场索引
 * 当远程不可用时，自动回退到内置 Demo Registry
 */
export async function fetchMarketIndex(
  registryUrl: string = DEFAULT_REGISTRY_URL
): Promise<MarketRegistryIndex> {
  try {
    const response = await fetch(registryUrl, {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`Failed to fetch market index: ${response.status}`);
    }
    return response.json() as Promise<MarketRegistryIndex>;
  } catch (error) {
    console.warn('[Marketplace] Remote registry failed, falling back to demo registry:', error);
    // Return demo registry with updated timestamp
    return {
      ...demoRegistryIndex,
      updatedAt: new Date().toISOString(),
      isDemo: true,
    };
  }
}

/**
 * 从远程 URL 加载 Agent manifest
 */
export async function fetchMarketManifest(manifestUrl: string): Promise<AgentManifest> {
  const response = await fetch(manifestUrl, {
    headers: { Accept: 'text/yaml,application/yaml,text/plain' },
  });
  if (!response.ok) {
    throw new Error(`Failed to fetch manifest: ${response.status}`);
  }
  const text = await response.text();
  return yaml.load(text) as AgentManifest;
}

// ───────────────────────────────────────────────
// 搜索与过滤
// ───────────────────────────────────────────────

export function searchMarketAgents(
  index: MarketRegistryIndex,
  query: string,
  tag?: string
): MarketSearchResult {
  const lowerQuery = query.toLowerCase().trim();

  const filtered = index.agents.filter((agent) => {
    const matchesQuery =
      !lowerQuery ||
      agent.name.toLowerCase().includes(lowerQuery) ||
      agent.displayName.toLowerCase().includes(lowerQuery) ||
      agent.description.toLowerCase().includes(lowerQuery) ||
      agent.tags.some((t) => t.toLowerCase().includes(lowerQuery));

    const matchesTag = !tag || agent.tags.includes(tag);

    return matchesQuery && matchesTag;
  });

  return { entries: filtered, total: filtered.length };
}

export function getMarketTags(index: MarketRegistryIndex): string[] {
  const tagSet = new Set<string>();
  for (const agent of index.agents) {
    for (const tag of agent.tags) {
      tagSet.add(tag);
    }
  }
  return Array.from(tagSet).sort();
}

// ───────────────────────────────────────────────
// 安装管理（本地缓存）
// ───────────────────────────────────────────────

const MARKET_CACHE_KEY = 'clawdao_market_cache';
const INSTALLED_MARKET_KEY = 'clawdao_market_installed';

export interface MarketCache {
  registryUrl: string;
  index: MarketRegistryIndex;
  fetchedAt: string;
}

export function getMarketCache(): MarketCache | null {
  try {
    const raw = localStorage.getItem(MARKET_CACHE_KEY);
    return raw ? (JSON.parse(raw) as MarketCache) : null;
  } catch {
    return null;
  }
}

export function saveMarketCache(cache: MarketCache): void {
  localStorage.setItem(MARKET_CACHE_KEY, JSON.stringify(cache));
}

export function getInstalledMarketAgents(): string[] {
  try {
    const raw = localStorage.getItem(INSTALLED_MARKET_KEY);
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
}

export function addInstalledMarketAgent(agentId: string): void {
  const installed = getInstalledMarketAgents();
  if (!installed.includes(agentId)) {
    installed.push(agentId);
    localStorage.setItem(INSTALLED_MARKET_KEY, JSON.stringify(installed));
  }
}

export function removeInstalledMarketAgent(agentId: string): void {
  const installed = getInstalledMarketAgents().filter((id) => id !== agentId);
  localStorage.setItem(INSTALLED_MARKET_KEY, JSON.stringify(installed));
}

export function isMarketAgentInstalled(agentId: string): boolean {
  return getInstalledMarketAgents().includes(agentId);
}

// ── Plan 051 §1.1: Employee template publish/install ──────────────────
//
// These two functions wrap `employees/publish.ts` + `install.ts` so
// the UI layer (EmployeeManager, Boss rail "Save as template") can call
// them through the existing marketplace service surface without reaching
// into the `employees/` folder directly.

import type { Employee } from '@clawdao/shared-types';
import { writeEmployeeTemplate } from '../employees/publish';

/** Save an Employee to `~/.clawdao/employee-templates/<name>.yaml`. */
export async function publishEmployeeTemplate(
  employee: Employee,
  fileName?: string,
): Promise<string> {
  return writeEmployeeTemplate(employee, fileName);
}
