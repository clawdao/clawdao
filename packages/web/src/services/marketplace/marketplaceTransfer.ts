/**
 * marketplaceTransfer.ts — 「发现」市场资产的**统一传输契约**
 *
 * v1.0.32 / plan 069
 *
 * ## 为什么要有这个文件
 *
 * 市场卖 6 类资产（app / skill / mcp / prompt / employee / template），
 * 但两侧各写各的：
 *   · 市场侧只认 `clawdao://marketplace/install?uuid=&name=&url=` —— **连 type 都没有**，
 *     客户端因此无法判断该走哪条落地通道；
 *   · 客户端把 7 类全当「下载目录 + 注册为应用」，装提示词会真的去下载一个目录。
 *
 * 所以这里定一份**两侧共用的 type 契约**：
 *   1. `MARKETPLACE_ASSET_TYPES` —— 唯一的类型清单（改这里就够，不散落 if/else）
 *   2. 每类的**动词**（安装/应用/添加/注册/复制/导入）与**落地说明**
 *   3. 每类 snapshot 的**构造与校验**（发布出去 / 装进来走同一套）
 *
 * ⚠️ 判据只有一条：**这个类型的「落地动作」在物理上能不能执行。**
 * 执行不了的就不能挂「安装」二字 —— 提示词没有落地位置，组织模板落地的是
 * 「一批员工 + 一张协作图」。
 *
 * @see docs/plans/v1/v1.0.32/069-marketplace-asset-type-divergence.md
 */

import type { OrgEdgeType } from '@clawdao/shared-types';

// ---------------------------------------------------------------------------
// 1. 类型清单 —— 两侧唯一真源
// ---------------------------------------------------------------------------

/**
 * 市场支持的资产类型。
 *
 * ⚠️ `plugin` **刻意不在这里**：ClawDao 没有宿主扩展点，插件装不进去，
 * 已从 ddn-hub 侧彻底删除（库里 0 行）。不要为它加兼容分支。
 * ⚠️ `template` = **组织模板**（一整套员工 + 协作关系），
 * **与 prompt 正交** —— 2026-10-12 曾误判为「提示词的子类型」而删掉，已恢复。
 */
export const MARKETPLACE_ASSET_TYPES = [
  'app',
  'skill',
  'mcp',
  'prompt',
  'employee',
  'template',
] as const;

export type MarketplaceAssetType = (typeof MARKETPLACE_ASSET_TYPES)[number];

export function isMarketplaceAssetType(v: unknown): v is MarketplaceAssetType {
  return (
    typeof v === 'string' &&
    (MARKETPLACE_ASSET_TYPES as readonly string[]).includes(v)
  );
}

// ---------------------------------------------------------------------------
// 2. 每类资产的动词与落地语义
// ---------------------------------------------------------------------------

export type MarketplaceVerb =
  | '安装'
  | '应用'
  | '添加'
  | '注册'
  | '复制'
  | '导入';

export interface MarketplaceAssetSpec {
  type: MarketplaceAssetType;
  /** UI 上的中文名（市场卡片 / 详情页一致） */
  label: string;
  /** 主动作动词 —— 每类不同，这是本 plan 的核心结论 */
  verb: MarketplaceVerb;
  /** 落地到 ClawDao 的什么位置（给人看的承诺） */
  landsAt: string;
  /** 卡片上**不该**出现的指标（评分/下载数对纯文本与团队在概念上不成立） */
  noMetrics?: 'rating' | 'downloads';
  /** 落地是否需要用户先提供密钥/权限 */
  needsUserInput?: boolean;
}

export const ASSET_SPECS: Record<MarketplaceAssetType, MarketplaceAssetSpec> = {
  app: {
    type: 'app',
    label: '应用',
    verb: '安装',
    landsAt: '下载目录 → registerMarketplaceProject（注册为应用）',
  },
  skill: {
    type: 'skill',
    label: '技能',
    verb: '添加',
    landsAt: '~/.clawdao/skills/<id>/SKILL.md',
    noMetrics: 'rating',
    needsUserInput: true, // D-7：逐项勾选权限，不勾不能继续
  },
  mcp: {
    type: 'mcp',
    label: 'MCP',
    verb: '注册',
    landsAt: '~/.clawdao/services/<name>.json + .env（0600）',
    needsUserInput: true, // 要填密钥 + 测试连通
  },
  prompt: {
    type: 'prompt',
    label: '提示词',
    verb: '复制',
    landsAt: '图1 提示词模板弹窗（PromptTemplatePicker.onPick）',
    noMetrics: 'rating',
  },
  employee: {
    type: 'employee',
    label: '数字员工',
    verb: '应用',
    landsAt: 'presetTransfer 导入 → employees 表（49 列）',
    noMetrics: 'rating',
  },
  template: {
    type: 'template',
    label: '组织模板',
    verb: '导入',
    landsAt: '组织编排画布：一批员工 + 一张协作图',
    noMetrics: 'rating',
  },
};

// ---------------------------------------------------------------------------
// 3. snapshot 契约
// ---------------------------------------------------------------------------

/** 所有 snapshot 共用的信封。ddn-hub 存进 marketplace_asset.configSnapshot。 */
export interface MarketplaceSnapshot {
  /** 信封版本 —— 与资产生命周期解耦，只描述 snapshot 本身的结构 */
  snapshotVersion: '1.0';
  /** 冗余存一份类型，防止 detail/install 只拿到 snapshot 时无从判断 */
  assetType: MarketplaceAssetType;
  /** 人类可读名（市场卡片、错误提示用） */
  name?: string;
  /** 具体载荷，按类型不同而不同 */
  payload: unknown;
}

// ---------------------------------------------------------------------------
// 3a. 组织模板（template）—— 复用组织编排「导出」的既有格式
// ---------------------------------------------------------------------------

/**
 * 组织编排导出的节点/边形状。
 *
 * ⚠️ 这不是新发明的格式 —— 它就是 `OrgEditorCanvas.handleExportOrg` 已经在写、
 * `handleFileImport` 已经在读的那份。**导出到市场与导入自市场必须用同一份**，
 * 否则「组织模板」在市场里装的和你导出的不是同一个东西。
 */
export interface OrgSnapshotNode {
  id: string;
  type?: string;
  position: { x: number; y: number };
  data: Record<string, unknown>;
}

export interface OrgSnapshotEdge {
  id: string;
  source: string;
  target: string;
  type?: string;
  data?: Record<string, unknown>;
}

export interface OrgTemplatePayload {
  version: string;
  exportedAt: string;
  nodes: OrgSnapshotNode[];
  edges: OrgSnapshotEdge[];
}

/** 组织编排导出边上的协作关系类型（与 org-editor/constants.ts 对齐）。 */
const ORG_EDGE_TYPES: readonly OrgEdgeType[] = [
  'hierarchy',
  'collaborate',
  'escalate',
  'consult',
];

/**
 * 把组织编排画布的当前状态构造为可发布的 snapshot。
 *
 * 与 `handleExportOrg` 的区别：那个是**给人下载的文件**，这个是**给市场的载荷**，
 * 且必须经过 `validateOrgPayload` 校验 —— 导出到市场的组织模板如果形状不对，
 * 别人装进来会直接把画布清空。
 */
export function buildOrgTemplateSnapshot(input: {
  nodes: OrgSnapshotNode[];
  edges: OrgSnapshotEdge[];
  name?: string;
}): MarketplaceSnapshot {
  const payload: OrgTemplatePayload = {
    version: '1.0.0',
    exportedAt: new Date().toISOString(),
    nodes: input.nodes,
    edges: input.edges,
  };
  const problems = validateOrgPayload(payload);
  if (problems.length > 0) {
    throw new Error(`组织模板不完整，无法发布：${problems.join('；')}`);
  }
  return {
    snapshotVersion: '1.0',
    assetType: 'template',
    name: input.name,
    payload,
  };
}

/**
 * 校验组织模板载荷。
 *
 * 返回**人话问题列表**（空数组 = 通过），而不是抛异常 —— 发布前要让用户
 * 一眼看到「缺 3 个节点、2 条边指向不存在的节点」，而不是提交后才报错。
 */
export function validateOrgPayload(payload: unknown): string[] {
  const problems: string[] = [];
  if (!payload || typeof payload !== 'object') {
    return ['载荷不是对象'];
  }
  const p = payload as Partial<OrgTemplatePayload>;

  if (!Array.isArray(p.nodes)) {
    problems.push('缺少 nodes 数组');
    return problems;
  }
  if (!Array.isArray(p.edges)) {
    problems.push('缺少 edges 数组');
    return problems;
  }

  p.nodes.forEach((n, i) => {
    if (!n || typeof n.id !== 'string' || !n.id) {
      problems.push(`第 ${i + 1} 个节点缺 id`);
      return;
    }
    if (!n.position || typeof n.position.x !== 'number' || typeof n.position.y !== 'number') {
      problems.push(`节点「${n.id}」缺合法 position{x,y}`);
    }
    if (!n.data || typeof n.data !== 'object') {
      problems.push(`节点「${n.id}」缺 data`);
    }
  });

  const ids = new Set(p.nodes.filter((n) => n?.id).map((n) => n.id));
  p.edges.forEach((e, i) => {
    if (!e || typeof e.source !== 'string' || typeof e.target !== 'string') {
      problems.push(`第 ${i + 1} 条边缺 source/target`);
      return;
    }
    if (!ids.has(e.source)) {
      problems.push(`边 ${e.source}→${e.target} 的起点不在节点里`);
    }
    if (!ids.has(e.target)) {
      problems.push(`边 ${e.source}→${e.target} 的终点不在节点里`);
    }
    // 协作关系类型要对齐 org-editor 的四类，否则装进画布画不出正确的连线样式
    const et = e.type;
    if (et && !ORG_EDGE_TYPES.includes(et as OrgEdgeType)) {
      problems.push(
        `边 ${e.source}→${e.target} 的类型「${et}」不认识（应为 ${ORG_EDGE_TYPES.join('/')}）`,
      );
    }
  });

  if (p.nodes.length === 0) {
    problems.push('没有任何节点 —— 组织模板至少要 1 位成员');
  }
  return problems;
}

/**
 * 从市场拿到的 snapshot 还原成组织编排能直接吃的载荷。
 *
 * 与 `handleFileImport` 的关系：那处校验的是「文件」，这里校验的是「市场资产」。
 * 同样必须**先校验再 setNodes** —— 否则一个坏资产能把用户画布清成空数组。
 */
export function parseOrgTemplateSnapshot(
  snapshot: unknown,
): { payload: OrgTemplatePayload; problems: string[] } {
  const env = snapshot as Partial<MarketplaceSnapshot> | null;
  if (!env || typeof env !== 'object') {
    return { payload: { version: '', exportedAt: '', nodes: [], edges: [] }, problems: ['snapshot 不是对象'] };
  }
  if (env.assetType && env.assetType !== 'template') {
    return {
      payload: { version: '', exportedAt: '', nodes: [], edges: [] },
      problems: [`这是个「${env.assetType}」资产，不是组织模板`],
    };
  }
  const problems = validateOrgPayload(env.payload);
  if (problems.length > 0) {
    return { payload: { version: '', exportedAt: '', nodes: [], edges: [] }, problems };
  }
  return { payload: env.payload as OrgTemplatePayload, problems: [] };
}

// ---------------------------------------------------------------------------
// 3b. 员工模板（employee）—— 复用 presetTransfer 的 bundle
// ---------------------------------------------------------------------------

/**
 * 员工模板载荷 = `presetTransfer.ts` 的 `PresetExportBundle` 原样。
 * 刻意不重新定义：**弹窗导出的 JSON 和发布到市场的必须是同一份**，
 * 否则「导出 → 发布 → 别人应用」这条链会在中途换格式。
 */
export interface EmployeeTemplatePayload {
  version: '1.0';
  kind: 'employee-templates';
  exportedAt: string;
  presets: unknown[];
}

export function buildEmployeeTemplateSnapshot(input: {
  presets: unknown[];
  name?: string;
}): MarketplaceSnapshot {
  if (!Array.isArray(input.presets) || input.presets.length === 0) {
    throw new Error('没有可发布的员工模板');
  }
  return {
    snapshotVersion: '1.0',
    assetType: 'employee',
    name: input.name,
    payload: {
      version: '1.0',
      kind: 'employee-templates',
      exportedAt: new Date().toISOString(),
      presets: input.presets,
    } satisfies EmployeeTemplatePayload,
  };
}

// ---------------------------------------------------------------------------
// 4. 通用：从任意来源取出 snapshot
// ---------------------------------------------------------------------------

/**
 * ddn-hub 的资产行把内容放在 `configSnapshot`；老资产走 `configUrl` 由
 * configLoader 远程刷进同一列。所以**统一从 configSnapshot 取**。
 *
 * 为什么不直接 fetch configUrl：桌面端跨域拉远程 JSON 既要 CORS 又没有
 * 凭据，且失败时无法给用户「这个资产坏了」以外的信息。
 */
export function extractSnapshot(asset: {
  configSnapshot?: unknown;
  configUrl?: string | null;
}): { snapshot: MarketplaceSnapshot | null; problems: string[] } {
  const raw = asset.configSnapshot;
  if (raw === null || raw === undefined) {
    if (asset.configUrl) {
      return {
        snapshot: null,
        problems: [
          '这个资产的内容托管在远程 configUrl，客户端暂不支持直接拉取（请让发布方改为内联发布）',
        ],
      };
    }
    return { snapshot: null, problems: ['资产没有内容（configSnapshot 为空）'] };
  }
  if (typeof raw !== 'object') {
    return { snapshot: null, problems: ['configSnapshot 不是对象'] };
  }
  const env = raw as MarketplaceSnapshot;
  if (!isMarketplaceAssetType(env.assetType)) {
    return {
      snapshot: null,
      problems: [`资产声明的类型「${String(env.assetType)}」不认识`],
    };
  }
  return { snapshot: env, problems: [] };
}
// ---------------------------------------------------------------------------
// 5. deep link 解析 —— 「市场 → 本地」那半边的入口
// ---------------------------------------------------------------------------

/**
 * 市场点「安装/应用/添加/注册/复制/导入」时 ddn-hub 生成的 deeplink。
 *
 * ⚠️ `type` 是 2026-10-12 才加的，之前**只有 uuid/name/url/priceType**，
 * 于是 6 类资产共用一条落地路径 —— 装提示词会真的去下载一个目录、
 * 注册成一个应用。加上 type 是客户端能分化的一切前提（P0）。
 */
export interface ParsedMarketplaceLink {
  uuid: string;
  name: string;
  /** 下载地址。**只有 app 才有**；内联发布（inline snapshot）的资产没有 */
  url: string;
  priceType: 'free' | 'points' | 'paid';
  token: string;
  /** ⭐ 资产类型 —— 缺失时按 app 处理（老 deeplink 向后兼容） */
  type: MarketplaceAssetType;
}

/**
 * 解析 `clawdao://marketplace/install?...`。
 *
 * 校验口径与既有 `MarketplaceInstallHandler.parseUrl` 保持一致
 * （长度上限、控制字符、UUID/URL 正则），**不放松** —— 这是从外部
 * （浏览器 deeplink）进来的数据，放松等于给了一条注入通道。
 *
 * @returns 解析失败返回 null（调用方按「不是安装链接」处理，不要抛）
 */
export function parseMarketplaceDeepLink(raw: unknown): ParsedMarketplaceLink | null {
  try {
    if (typeof raw !== 'string' || raw.length > 2048) return null;
    if (/[\r\n\t\0]/.test(raw)) return null;

    const url = new URL(raw);
    if (url.protocol !== 'clawdao:') return null;
    const host = url.hostname;
    const path = url.pathname.replace(/^\/+/, '');
    if (host !== 'marketplace' || path !== 'install') return null;

    const params = url.searchParams;
    const uuid = params.get('uuid') || '';
    const sourceUrl = params.get('url') || '';
    if (!/^[a-zA-Z0-9-]{8,64}$/.test(uuid)) return null;
    if (sourceUrl && !/^https?:\/\//.test(sourceUrl)) return null;
    if (sourceUrl.length > 1024) return null;

    const priceType = params.get('priceType') || 'free';
    const token = params.get('token') || '';
    if (token.length > 512) return null;

    // ⚠️ type 不认识时**不能**默默当 app —— 那正是「装提示词变应用」的成因。
    // 明确拒掉，交给调用方给人话提示。
    const rawType = params.get('type');
    if (rawType && !isMarketplaceAssetType(rawType)) return null;

    return {
      uuid,
      name: (params.get('name') || '应用').slice(0, 80),
      url: sourceUrl,
      priceType: ['free', 'points', 'paid'].includes(priceType)
        ? (priceType as ParsedMarketplaceLink['priceType'])
        : 'free',
      token,
      // 没有 type 参数 = 老版本市场生成的链接，仍按 app 处理
      type: rawType ? (rawType as MarketplaceAssetType) : 'app',
    };
  } catch {
    return null;
  }
}

/**
 * 该链接是否走「应用安装」通道。
 *
 * 只有 app 是「下载 + 运行」；其余 5 类是「导入/应用/注册/复制」，
 * 走的是完全不同的落地路径，**绝不能**退回 app 通道。
 */
export function isAppInstallLink(link: ParsedMarketplaceLink): boolean {
  return link.type === 'app';
}
