/**
 * publishSubmit.ts —— 「去发布」的提交链路（路线 A：直连 ddn-hub 用户资产 API）
 *
 * ⭐ v1.0.41 / plan 204：
 *   · 不走 iframe、不走 postMessage：`accountFetch`（sidecar 唯一出口）+
 *     `getDdnHubAuthHeaders()`（`Authorization: lims_…` + `X-Dao-Id`）；
 *   · 一次只发一项：创建草稿 `POST /api/v1/marketplace/user/assets`（服务端强制 draft）
 *     → 提审 `POST …/:uuid/submit`（服务端串 AI 审计：PASS ⇒ active，其余 ⇒ pending）；
 *   · 提交审核（mode='submit'）才打包 —— 「保存草稿」（mode='draft'）不打包；
 *   · 进度按 6 步回报：读取源文件 → 自动打包 → 计算校验和 → 上传安装包 →
 *     创建草稿 → 提交审核。失败停在该步、不吞服务端原文（409/400/401 等）。
 *
 * ⚠️ 关于「上传安装包」这一步的如实说明：
 *   ddn-hub 当前**没有**安装包二进制上传端点 —— 草稿只接受 inline `configSnapshot`。
 *   ⇒ 这里把打包产出的**安装包清单**（文件名 / 大小 / sha256 / 包内文件）写进
 *   `configSnapshot.package`，与安装用正文一起随草稿提交；包字节不进服务端。
 *   （见 docs/plans/v1/v1.0.41/204-unified-publish-center.md §6）
 */

import { accountFetch, type AccountFetchResponse } from '../http/accountFetch';
import { getDdnHubAuthHeaders } from '../accountBridge';
import { getAccountBaseUrl } from '../ddnHubConfig';
import {
  getEnvelopeMessage,
  isSuccessEnvelope,
  type DdnHubApiEnvelope,
} from '../http/ddnHubApi';
import { buildMcpSnapshot, buildSkillSnapshot } from './assetSnapshots';
import { buildEmployeeTemplateSnapshot, type MarketplaceSnapshot } from './marketplaceTransfer';
import { packagePublishSource, type PublishPackage } from './publishPackager';
import type { ParsedPublishSource } from './publishParse';
import type { SkillPermission } from './skillImport';
import type { MCPServerConfig } from '../mcp/types';

// ---------------------------------------------------------------------------
// 定价（平台字段，唯一可改）
// ---------------------------------------------------------------------------

export interface PublishPricingInput {
  priceType: 'free' | 'points' | 'paid';
  pointsCost: number;
  price: number;
}

/** 校验定价：返回错误文案列表（空数组 = 合法）。与 §1.5 口径一致。 */
export function validatePricing(pricing: PublishPricingInput): string[] {
  const errors: string[] = [];
  if (pricing.priceType === 'points') {
    const v = pricing.pointsCost;
    if (!Number.isInteger(v) || v < 1 || v > 100000) {
      errors.push('积分数量需为 1~100000 的整数');
    }
  }
  if (pricing.priceType === 'paid') {
    const v = pricing.price;
    if (!Number.isFinite(v) || v <= 0) {
      errors.push('付费金额需大于 0');
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------
// 发布身份前置拦截
// ---------------------------------------------------------------------------

export interface PublishAuthSessionLike {
  needsDaoSelection?: boolean;
  daoId?: string;
  daoName?: string;
}

/** 发布前置拦截文案；`null` = 可以发布。 */
export function getPublishAuthBlockMessage(args: {
  loggedIn: boolean;
  session: PublishAuthSessionLike | null;
}): string | null {
  if (!args.loggedIn) return '请先在顶栏登录 ddn-hub 账号，再发布到市场';
  if (args.session?.needsDaoSelection) {
    return '你的账号属于多个组织，请先在顶栏选择要发布的组织';
  }
  if (!args.session?.daoId) {
    return '未选定发布组织，请先在顶栏选择要发布的组织';
  }
  return null;
}

/** 顶部「发布身份」展示。 */
export function describePublishIdentity(args: {
  loggedIn: boolean;
  session: PublishAuthSessionLike | null;
}): { ok: boolean; text: string } {
  const blocked = getPublishAuthBlockMessage(args);
  if (blocked) {
    return {
      ok: false,
      text: args.loggedIn ? '未选组织 · 请先在顶栏选择' : '未登录 ddn-hub 账号',
    };
  }
  return {
    ok: true,
    text: `已选组织 · ${args.session?.daoName || args.session?.daoId || ''}`,
  };
}

// ---------------------------------------------------------------------------
// 快照与请求体
// ---------------------------------------------------------------------------

/**
 * 构造随草稿提交的正文（`configSnapshot`）。
 *
 * 员工 / 技能 / MCP 复用既有 `build*Snapshot` —— **发的和装的是同一份**。
 * 应用用轻量 `app` 快照（项目名 / 标识 / 版本 / 关联项目 uuid）。
 */
export function buildPublishSnapshot(parsed: ParsedPublishSource): MarketplaceSnapshot {
  if (parsed.kind === 'skill') {
    const content = parsed.content as {
      id: string;
      permissions: SkillPermission[];
      sourceText: string;
    };
    return buildSkillSnapshot({
      id: content.id,
      name: parsed.name,
      description: parsed.description,
      permissions: content.permissions,
      content: content.sourceText,
    });
  }
  if (parsed.kind === 'mcp') {
    const content = parsed.content as { server: Record<string, unknown> };
    return buildMcpSnapshot({
      server: content.server as unknown as MCPServerConfig,
      name: parsed.name,
    });
  }
  if (parsed.kind === 'employee') {
    const content = parsed.content as { preset: unknown };
    return buildEmployeeTemplateSnapshot({ presets: [content.preset], name: parsed.name });
  }
  const content = parsed.content as { project: Record<string, unknown> };
  return {
    snapshotVersion: '1.0',
    assetType: 'app',
    name: parsed.name,
    payload: { ...content.project },
  };
}

/** 构造 `POST /api/v1/marketplace/user/assets` 的请求体。 */
export function buildCreateAssetBody(
  parsed: ParsedPublishSource,
  pricing: PublishPricingInput,
  configSnapshot: MarketplaceSnapshot & { package?: Record<string, unknown> },
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    type: parsed.kind,
    slug: parsed.slug,
    name: parsed.name,
    description: parsed.description,
    version: parsed.version || '1.0.0',
    category: parsed.category,
    tags: parsed.tags,
    readme: parsed.readme,
    priceType: pricing.priceType,
    pointsCost: pricing.priceType === 'points' ? pricing.pointsCost : 0,
    price: pricing.priceType === 'paid' ? pricing.price : 0,
    configSnapshot,
  };
  if (parsed.author) body.author = parsed.author;
  if (parsed.license) body.license = parsed.license;
  if (parsed.kind === 'app') {
    const uuid = (parsed.content as { projectUuid?: unknown }).projectUuid;
    if (typeof uuid === 'string' && uuid) body.projectUuid = uuid;
  }
  return body;
}

// ---------------------------------------------------------------------------
// 提交（6 步进度）
// ---------------------------------------------------------------------------

export const SUBMIT_STAGES = [
  { key: 'read', label: '读取源文件' },
  { key: 'package', label: '自动打包' },
  { key: 'checksum', label: '计算校验和' },
  { key: 'upload', label: '上传安装包' },
  { key: 'draft', label: '创建草稿' },
  { key: 'submit', label: '提交审核' },
] as const;

export type SubmitStageKey = (typeof SUBMIT_STAGES)[number]['key'];

export interface StageState {
  key: SubmitStageKey;
  label: string;
  state: 'pending' | 'active' | 'done' | 'failed';
  detail?: string;
}

export interface SubmitResult {
  ok: boolean;
  outcome: 'listed' | 'pending' | 'draft' | 'error';
  /** 给用户看的结果文案（失败时 = 服务端原文或前置校验文案） */
  message: string;
  /** 失败时的补充指引（如 409 指向改源文件里的标识） */
  hint?: string;
  uuid?: string;
  httpStatus?: number;
  failedStage?: SubmitStageKey;
  aiReviewStatus?: string;
  package?: {
    fileName: string;
    files: string[];
    sizeBytes: number;
    sizeKb: number;
    sha256: string;
  };
}

export interface SubmitPublishOptions {
  parsed: ParsedPublishSource;
  pricing: PublishPricingInput;
  /** 'submit' = 打包 → 创建草稿 → 提审；'draft' = 只创建草稿（不打包） */
  mode: 'submit' | 'draft';
  onProgress?: (stages: StageState[]) => void;
}

function initialStages(): StageState[] {
  return SUBMIT_STAGES.map((s) => ({ key: s.key, label: s.label, state: 'pending' }));
}

function errorMessageOf(res: AccountFetchResponse, fallback: string): string {
  return getEnvelopeMessage(res.json, res.error || `${fallback}（HTTP ${res.status}）`);
}

function hintForStatus(status: number): string | undefined {
  if (status === 409) {
    return '标识（slug）与已有内容重复：请改源文件里的 name / 标识后重新解析，不要在表单里手改';
  }
  if (status === 401) {
    return '登录已失效：请重新登录 ddn-hub 账号后再发布';
  }
  if (status === 413) {
    return '内容体积超过服务端上限（configSnapshot ≤ 512KB）：请精简源文件后重试';
  }
  return undefined;
}

/**
 * 提交一项内容。
 *
 * ⚠️ 永不抛错：所有失败都折算成 `SubmitResult { ok:false, outcome:'error' }`
 *   （带 `failedStage` 与原文 `message`），调用方按结果展示即可。
 */
export async function submitPublishAsset(options: SubmitPublishOptions): Promise<SubmitResult> {
  const { parsed, pricing, mode, onProgress } = options;
  const stages = initialStages();
  const emit = () => onProgress?.(stages.map((s) => ({ ...s })));
  const mark = (key: SubmitStageKey, state: StageState['state'], detail?: string) => {
    const target = stages.find((s) => s.key === key);
    if (target) {
      target.state = state;
      if (detail !== undefined) target.detail = detail;
    }
    emit();
  };

  if (parsed.status !== 'ready') {
    const first = parsed.issues[0];
    return {
      ok: false,
      outcome: 'error',
      message: first
        ? `源文件还有未解决的问题：${first.message}`
        : '源文件未通过解析，无法发布',
    };
  }
  const pricingErrors = validatePricing(pricing);
  if (pricingErrors.length > 0) {
    return { ok: false, outcome: 'error', message: pricingErrors[0] };
  }

  const headers = await getDdnHubAuthHeaders();
  if (!headers.Authorization) {
    return {
      ok: false,
      outcome: 'error',
      httpStatus: 401,
      message: '请先在顶栏登录 ddn-hub 账号，再发布到市场',
    };
  }
  if (!headers['X-Dao-Id']) {
    return {
      ok: false,
      outcome: 'error',
      message: '你的账号属于多个组织，请先在顶栏选择要发布的组织',
    };
  }

  emit();
  const base = getAccountBaseUrl().replace(/\/+$/, '');

  // ① 读取源文件（源文件在选定时已读入 parsed.sourceText；这里只记录来源）
  mark('read', 'active');
  if (!parsed.sourceText.trim()) {
    mark('read', 'failed', '源文件内容为空');
    return { ok: false, outcome: 'error', failedStage: 'read', message: '源文件内容为空，无法发布' };
  }
  mark('read', 'done', parsed.sourceFile);

  // ② 自动打包（仅提审模式；保存草稿不打包）
  let pkg: PublishPackage | undefined;
  if (mode === 'submit') {
    mark('package', 'active');
    try {
      pkg = await packagePublishSource({
        kind: parsed.kind,
        slug: parsed.slug,
        version: parsed.version || '1.0.0',
        name: parsed.name,
        description: parsed.description,
        sourceText: parsed.sourceText,
        content: parsed.content,
      });
      mark('package', 'done', `${pkg.fileName}（${pkg.sizeKb} KB，包内 ${pkg.files.join('、')}）`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      mark('package', 'failed', message);
      return { ok: false, outcome: 'error', failedStage: 'package', message: `自动打包失败：${message}` };
    }

    // ③ 计算校验和
    mark('checksum', 'active');
    mark('checksum', 'done', `sha256: ${pkg.sha256}`);
  }

  // ④ 上传安装包 ⇒ 装配 configSnapshot（含安装包清单）
  mark('upload', 'active');
  let configSnapshot: MarketplaceSnapshot & { package?: Record<string, unknown> };
  try {
    const snapshot = buildPublishSnapshot(parsed);
    configSnapshot = pkg
      ? {
          ...snapshot,
          package: {
            fileName: pkg.fileName,
            files: pkg.files,
            sizeBytes: pkg.sizeBytes,
            sizeKb: pkg.sizeKb,
            sha256: pkg.sha256,
          },
        }
      : snapshot;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    mark('upload', 'failed', message);
    return { ok: false, outcome: 'error', failedStage: 'upload', message: `正文装配失败：${message}` };
  }
  if (pkg) {
    mark('upload', 'done', `${pkg.fileName} · ${pkg.sha256.slice(0, 12)}…（清单随草稿提交）`);
  } else {
    mark('upload', 'done', '保存草稿不打包 —— 仅提交正文');
  }

  const packageInfo = pkg
    ? {
        fileName: pkg.fileName,
        files: pkg.files,
        sizeBytes: pkg.sizeBytes,
        sizeKb: pkg.sizeKb,
        sha256: pkg.sha256,
      }
    : undefined;
  const failure = (stage: SubmitStageKey, message: string, httpStatus?: number): SubmitResult => {
    mark(stage, 'failed', message);
    return {
      ok: false,
      outcome: 'error',
      failedStage: stage,
      message,
      httpStatus,
      hint: httpStatus ? hintForStatus(httpStatus) : undefined,
      package: packageInfo,
    };
  };

  // ⑤ 创建草稿
  mark('draft', 'active');
  const body = buildCreateAssetBody(parsed, pricing, configSnapshot);
  const createRes = await accountFetch({
    url: `${base}/api/v1/marketplace/user/assets`,
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body,
  });
  const createPayload = (createRes.json ?? null) as DdnHubApiEnvelope<{ uuid?: string }> | null;
  if (!createRes.ok || !isSuccessEnvelope(createPayload)) {
    return failure(
      'draft',
      errorMessageOf(createRes, '创建草稿失败'),
      createRes.status || undefined,
    );
  }
  const uuid = String(createPayload?.data?.uuid || '');
  if (!uuid) {
    return failure('draft', '创建草稿成功但服务端没有返回资产 uuid');
  }
  mark('draft', 'done', `uuid: ${uuid}`);

  if (mode === 'draft') {
    return {
      ok: true,
      outcome: 'draft',
      uuid,
      message: `草稿已保存（${uuid}）。之后点「提交审核」会触发自动打包 → 上传 → 提审`,
      package: packageInfo,
    };
  }

  // ⑥ 提交审核
  mark('submit', 'active');
  const submitRes = await accountFetch({
    url: `${base}/api/v1/marketplace/user/assets/${encodeURIComponent(uuid)}/submit`,
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: {},
  });
  const submitPayload = (submitRes.json ?? null) as
    | DdnHubApiEnvelope<{ status?: string; aiReviewStatus?: string; aiReviewRemark?: string }>
    | null;
  if (!submitRes.ok || !isSuccessEnvelope(submitPayload)) {
    const result = failure('submit', errorMessageOf(submitRes, '提交审核失败'), submitRes.status || undefined);
    return { ...result, uuid };
  }
  const data = submitPayload?.data ?? {};
  const listed = data.status === 'active' || data.aiReviewStatus === 'passed';
  const outcome = listed ? 'listed' : 'pending';
  const message = listed
    ? '已上架到「发现」市场（AI 审计通过）'
    : '已提交，等待平台人工审核';
  mark('submit', 'done', message);
  return {
    ok: true,
    outcome,
    uuid,
    message,
    aiReviewStatus: data.aiReviewStatus,
    package: packageInfo,
  };
}
