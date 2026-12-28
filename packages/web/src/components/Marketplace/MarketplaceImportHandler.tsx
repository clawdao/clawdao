/**
 * MarketplaceImportHandler — 「市场 → 本地」里**非应用**那 5 类的落地（v1.0.32 / plan 069）
 *
 * ## 为什么单独一个组件
 *
 * `MarketplaceInstallHandler` 处理的是 **app**：下载目录 → CEO 委派 → 注册为应用。
 * 其余 5 类的落地物**根本不是目录**：
 * · prompt     → 一段文本，插入图1 的提示词弹窗
 * · employee   → 一份人格配置，导入 employees 表
 * · template   → 一批员工 + 一张协作图，铺进组织编排画布
 * · skill      → 写 ~/.clawdao/skills/（还要先过权限确认）
 * · mcp        → 写 ~/.clawdao/services/<name>.json（还要先填密钥）
 *
 * 把它们塞进 InstallHandler 会让那个文件变成「6 种落地方式的大杂烩」，
 * 而且最危险的一点 —— **type 缺失时会被当成 app**，也就是今天
 * 「装提示词 → 真的下载一个目录并注册成应用」的成因。
 *
 * 本组件的职责就是：**接管并守住**这些类型。app 由兄弟组件管。
 *
 * @see docs/plans/v1/v1.0.32/069-marketplace-asset-type-divergence.md
 */

import { useEffect, useRef, useState } from 'react';
import { listen, type UnlistenFn } from '@/services/tauri';
import { getCurrent as getCurrentDeepLink } from '@tauri-apps/plugin-deep-link';
import { message } from 'antd';
import { useDispatch, useSelector } from 'react-redux';
import { useAppSelector } from '../../store/hooks';
import type { AppDispatch, RootState } from '../../store';
import { createEmployee } from '../../store/slices/employee.slice';
import { createOrgEdge, selectCurrentOrg } from '../../store/slices/org.slice';
import { safeUnlisten, safeUnlistenAll } from '../../services/tauriUnlisten';
import {
  ASSET_SPECS,
  isAppInstallLink,
  parseMarketplaceDeepLink,
  extractSnapshot,
  parseOrgTemplateSnapshot,
  type MarketplaceAssetType,
  type MarketplaceSnapshot,
} from '../../services/marketplace/marketplaceTransfer';
import { importEmployeeTemplateSnapshot } from '../../services/marketplace/employeeImport';
import { installOrgTemplate } from '../../services/marketplace/orgImport';
import { importPromptSnapshot } from '../../services/marketplace/promptImport';
import {
  parseSkillSnapshot,
  type SkillAsset,
} from '../../services/marketplace/skillImport';
import SkillPermissionDialog from './SkillPermissionDialog';
import { installSkillAsset } from '../../services/marketplace/installSkillAsset';
import {
  parseMcpSnapshot,
  registerMcpAsset,
  type McpAsset,
} from '../../services/marketplace/mcpImport';
import McpKeyDialog from './McpKeyDialog';
import { setMcpOverride } from '../../services/mcp/overrides';
import { mcpManager, mcpBridge } from '../../services/mcp/tauri-bridge';
import { pushMcpEnvToSidecar } from '../../services/mcp/envSync';

/** 落地结果 —— 交给调用方决定怎么提示，但**必须**是人话 */
export type LandingResult =
  | { ok: true; message: string }
  | { ok: false; message: string };

/**
 * 单类落地。
 *
 * ⚠️ 当前只把**有本地落点且已具备**的两类接上（employee / template），
 * 其余三类（prompt / skill / mcp）需要各自的 UI 与权限流程，
 * 在落地前**必须**显式告诉用户「还没接」，而不是静默成功。
 *
 * 静默成功是最坏的一种：用户以为装好了，实际什么也没发生，
 * 而市场那边的计数还涨了。
 */
export interface LandingDeps {
  createEmployee: (input: any) => Promise<unknown>;
  createOrgEdge: (input: any) => Promise<unknown>;
  orgId: string;
  /** 市场资产 uuid —— prompt 落地靠它做幂等（同一资产重复导入不堆重复条目） */
  originUuid?: string;
  /** D-7：技能落地必须先取得用户逐项同意，见 SkillPermissionDialog */
  requestSkillConsent?: (asset: SkillAsset) => void;
  /** MCP 落地必须先由用户填密钥，见 McpKeyDialog */
  requestMcpKeys?: (asset: McpAsset) => void;
}

export async function landAsset(
  type: MarketplaceAssetType,
  snapshot: MarketplaceSnapshot,
  name: string,
  deps: LandingDeps,
): Promise<LandingResult> {
  switch (type) {
    case 'employee': {
      return importEmployeeTemplateSnapshot(snapshot, name, deps);
    }
    case 'template': {
      return installOrgTemplate(snapshot, name, deps);
    }
    case 'prompt': {
      // ⭐ 无变量 → 直接落库；带变量 → 也只落库，**不代用户填值**
      //   （填值是「用」的那一刻的事，见 promptImport.ts 头部说明）
      const r = await importPromptSnapshot(snapshot, name, deps.originUuid);
      return { ok: r.ok, message: r.message };
    }
    case 'skill': {
      // ⚠️ 这里**只解析**，不安装。D-7 要求用户逐项勾选权限，
      //   而 `landAsset` 是无 UI 的纯函数 —— 它没有机会征求同意。
      //   所以由组件把解析结果交给 SkillPermissionDialog，同意后再真正写盘。
      const parsed = parseSkillSnapshot(snapshot);
      if (!parsed.ok) {
        return {
          ok: false,
          message: `无法添加「${name}」：${parsed.problems[0]}`,
        };
      }
      if (!deps.requestSkillConsent) {
        return { ok: false, message: '技能落地缺少权限确认通道，已中止（安全边界）' };
      }
      deps.requestSkillConsent(parsed.asset);
      return { ok: true, message: `正在等你确认「${name}」需要的权限…` };
    }
    case 'mcp': {
      // ⚠️ 同 skill：**只解析**，不注册。MCP 的密钥不能随市场资产分发，
      //   值必须用户自己填（弹窗），填完还要真连一次。
      const parsed = parseMcpSnapshot(snapshot);
      if (!parsed.ok) {
        return { ok: false, message: `无法注册「${name}」：${parsed.problems[0]}` };
      }
      if (!deps.requestMcpKeys) {
        return { ok: false, message: 'MCP 落地缺少密钥填写通道，已中止' };
      }
      deps.requestMcpKeys(parsed.asset);
      return { ok: true, message: `正在等你填写「${name}」需要的密钥…` };
    }
    case 'app':
      // 不该到这里 —— app 归 MarketplaceInstallHandler
      return { ok: false, message: '应用类请走安装通道' };
    default:
      return { ok: false, message: `不认识资产类型「${String(type)}」` };
  }
}

/** 从市场事件里取出 snapshot（inline 发布才有；远程 configUrl 的暂不支持） */
export function resolveSnapshot(asset: {
  configSnapshot?: unknown;
  configUrl?: string | null;
}): { snapshot: MarketplaceSnapshot | null; problems: string[] } {
  return extractSnapshot(asset);
}

/**
 * 校验「一个组织模板能不能装进来」—— 给 UI 用的纯函数，
 * 便于在展示前就知道会不会失败，而不是点了之后才发现。
 */
export function previewOrgTemplate(snapshot: MarketplaceSnapshot): string[] {
  const { problems } = parseOrgTemplateSnapshot(snapshot);
  return problems;
}

const MarketplaceImportHandler: React.FC = () => {
  const dispatch = useDispatch<AppDispatch>();
  // ⚠️ 员工是组织内的资产，必须挂到**当前组织**。
  // 取不到就明确拒绝，不要落到「无组织」状态去建一批孤儿员工。
  const orgId = useAppSelector(selectCurrentOrg)?.id ?? '';
  const processedRef = useRef<Set<string>>(new Set());
  // D-7：待确认的技能。**不会**自动安装 —— 必须经 SkillPermissionDialog 同意。
  const [pendingSkill, setPendingSkill] = useState<SkillAsset | null>(null);
  // MCP：待填密钥的服务 + 连接中状态
  const [pendingMcp, setPendingMcp] = useState<McpAsset | null>(null);
  const [mcpBusy, setMcpBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const unlistenFns: UnlistenFn[] = [];

    const handle = async (raw: unknown, payload?: unknown) => {
      const key = typeof raw === 'string' ? raw : JSON.stringify(raw);
      if (processedRef.current.has(key)) return;

      const link = parseMarketplaceDeepLink(raw);
      if (!link) return;
      // app 归兄弟组件 —— 这里不碰，也**不兜底**，否则就退回老 bug 了
      if (isAppInstallLink(link)) return;

      processedRef.current.add(key);
      const spec = ASSET_SPECS[link.type];

      const { snapshot, problems } = resolveSnapshot(payload as any);
      if (!snapshot) {
        message.error(
          `无法导入「${link.name}」：${problems[0] || '资产没有可用的正文'}`,
        );
        return;
      }
      if (snapshot.assetType !== link.type) {
        message.error(
          `「${link.name}」的类型对不上：链接说它是${spec.label}，正文却声明是${
            ASSET_SPECS[snapshot.assetType]?.label || snapshot.assetType
          }。已中止。`,
        );
        return;
      }

      const result = await landAsset(link.type, snapshot, link.name, {
        createEmployee: (input: any) =>
          dispatch(createEmployee(input)) as unknown as Promise<unknown>,
        createOrgEdge: (input: any) =>
          dispatch(createOrgEdge(input)) as unknown as Promise<unknown>,
        orgId,
        originUuid: link.uuid,
        requestSkillConsent: setPendingSkill,
        requestMcpKeys: setPendingMcp,
      });
      if (result.ok) message.success(result.message);
      else message.error(result.message);
    };

    // 1. 启动时补一次（macOS 启动通过 custom URL 唤起）
    getCurrentDeepLink()
      .then((urls: string[] | null) => {
        if (cancelled || !urls) return;
        urls.forEach((u) => void handle(u));
      })
      .catch((e: unknown) => console.warn('[deep-link] getCurrent failed:', e));

    // 2. OS scheme 唤起链（无 payload —— 内联资产走 iframe 桥）
    listen<string[]>('deep-link://new-url', (event) => {
      (event.payload || []).forEach((u) => void handle(u));
    })
      .then((u: UnlistenFn) => {
        if (cancelled) return safeUnlisten(u);
        unlistenFns.push(u);
      })
      .catch((e: unknown) => console.error('[deep-link] listen failed:', e));

    // 3. ddn-hub iframe 桥接：**带 payload** —— 内联发布的正文走这条
    listen<Array<{ url: string; payload?: unknown }>>(
      'marketplace-install',
      (event) => {
        (event.payload || []).forEach((item) => {
          if (typeof item === 'string') {
            void handle(item);
          } else if (item && typeof item.url === 'string') {
            void handle(item.url, item.payload);
          }
        });
      },
    )
      .then((u: UnlistenFn) => {
        if (cancelled) return safeUnlisten(u);
        unlistenFns.push(u);
      })
      .catch((e: unknown) =>
        console.error('[marketplace-install] import listen failed:', e),
      );

    return () => {
      cancelled = true;
      safeUnlistenAll(unlistenFns);
    };
  }, [dispatch, orgId]);

  // D-7 同意之后：真正写盘
  const confirmSkillInstall = async (asset: SkillAsset) => {
    setPendingSkill(null);
    try {
      // ⭐ v1.0.33 / fix-47 —— 装盘 + **刷新注册表**收拢到 `installSkillAsset`。
      //   之前这段埋在组件里 ⇒ 无法单测 ⇒ 「装完技能，能力弹窗里搜不到」
      //   这个 bug 能一直活着（用户 2026-10-30 实测）。
      const result = await installSkillAsset(asset);

      if (result.failed.length > 0) {
        // 非原子：成功的就是成功了，失败的要**逐个点名**
        message.warning(
          `已添加「${asset.name}」：${result.written} 个文件写入成功，` +
            `但 ${result.failed.length} 个失败（${result.failed.join('、')}）—— 该技能可能无法正常工作`,
        );
        return;
      }
      message.success(
        `已添加技能「${asset.name}」，可在「设置 › 能力 › 技能」使用`,
      );
    } catch (err: any) {
      message.error(`添加技能失败：${err?.message || '未知原因'}`);
    }
  };

  // MCP：填完密钥 → 注册 → 真连一次
  const confirmMcpRegister = async (asset: McpAsset, env: Record<string, string>) => {
    setMcpBusy(true);
    try {
      const r = await registerMcpAsset(asset, env, {
        setOverride: (id, partial) => setMcpOverride(id, partial),
        register: (config) => mcpManager.registerServer(config),
        testConnection: async (config) => {
          await mcpBridge.initializeServer(config.id);
        },
        pushEnv: (serverId, e) => pushMcpEnvToSidecar(serverId, e),
      });
      if (r.ok) message.success(r.message);
      else message.error(r.message);
    } finally {
      setMcpBusy(false);
      setPendingMcp(null);
    }
  };

  return (
    <>
      <SkillPermissionDialog
        open={!!pendingSkill}
        asset={pendingSkill}
        onConfirm={confirmSkillInstall}
        onCancel={() => setPendingSkill(null)}
      />
      <McpKeyDialog
        open={!!pendingMcp}
        asset={pendingMcp}
        busy={mcpBusy}
        onConfirm={confirmMcpRegister}
        onCancel={() => setPendingMcp(null)}
      />
    </>
  );
};

export default MarketplaceImportHandler;