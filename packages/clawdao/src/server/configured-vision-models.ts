/**
 * configured-vision-models.ts —— 「本机**已经配好**、且声明能读图」的模型清单。
 *
 * ## 为什么需要它（用户批注 #4）
 *
 * 用户说：
 *
 * > 「改用密钥调用视觉模型才真正的走进大模型，这一步能否**直接调用**，
 * >  而不是兜底」
 *
 * 「直接调用」的前提是**知道调哪个**。ClawDao 其实已经有这些信息：
 * `~/.clawdao/models.json`（模型目录，`input` 含 `image` 就是能读图）+
 * `~/.clawdao/auth.json`（provider → 密钥）。只是过去没人把它们读出来告诉模型，
 * 于是模型只能**猜**（于是猜成「先 pip install」）。
 *
 * ⇒ 本模块把这两份**已有配置**变成一句可用的话：「可以直接调
 *   `minimax-cn/MiniMax-M3.1-Flash`」，由 `image-fallback-plan` 排进兜底第一名。
 *
 * ## 判据（全部来自真实配置，零模型名硬编码 —— global-dev-rules §1）
 *
 * 一个模型算「已配置的视觉模型」需同时满足：
 *   ① `models.json` 里它声明了 `input` 含 `image`（**能力元数据**）；
 *   ② 它的 provider 在 `auth.json` 里有凭据（**已配密钥**，不需要现去申请）。
 *
 * ⚠️ 只要 provider 级凭据，**不**校验密钥是否有效（那需要发请求，属于钱与
 *   网络操作，不该在选模型时做）。
 * ⚠️ 读取失败（文件缺失 / 非法 JSON / 无权限）⇒ 返回 `[]`，**绝不抛错**：
 *   这条信息只用于把提示写得更具体，不该让回合失败。
 *
 * @module server/configured-vision-models
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { getClawdaoConfigHome } from './paths';
import type { ConfiguredVisionModel } from './image-fallback-plan';

/** provider id 归一（`MiniMax(CN)` / `minimax-cn` / `minimax_cn` 视为同一个）。 */
export function normalizeProviderKey(id: string): string {
  return (id ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** models.json 里我们关心的部分（宽松解析：外部文件，容忍脏数据）。 */
interface ModelsJsonLike {
  providers?: Record<string, { models?: Array<{ id?: unknown; input?: unknown }>; entryIds?: unknown[] }>;
}

/** auth.json 里我们关心的部分（`providerId → { type, key }`）。 */
type AuthJsonLike = Record<string, unknown>;

/**
 * 模型管理里「语音识别条目」的 id 前缀（渲染层约定，见 web 侧 `stt-endpoint.ts` /
 * `VoiceTab.tsx`：`local-stt-<名字>[-<时间戳>]`）。
 *
 * ⭐ 为什么需要它：语音识别条目也会被同步进 `models.json`，而它们**没有**输入模态
 * 元数据 ⇒ 被 fail-open 标成 `['text','image']` ⇒ 若不排除，这里会把
 * 「funasr/asr」当成「可选视觉模型」推荐给模型（真机 2026-12-13 实测）。
 */
const SPEECH_ENTRY_ID_PREFIX = 'local-stt-';

/**
 * 从别名表（`models.aliases.json`）里找出「全部条目都是语音识别」的 provider。
 * 别名表缺失 / 脏数据 ⇒ 返回空集（不排除任何 provider，行为与之前一致）。
 */
export function selectSpeechOnlyProviders(aliasesJson: unknown): Set<string> {
  const providers = (aliasesJson as ModelsJsonLike | undefined)?.providers;
  const excluded = new Set<string>();
  if (!providers || typeof providers !== 'object') return excluded;
  for (const [providerId, provider] of Object.entries(providers)) {
    if (!provider || typeof provider !== 'object') continue;
    const entryIds = (provider as { entryIds?: unknown }).entryIds;
    if (!Array.isArray(entryIds) || entryIds.length === 0) continue;
    const allSpeech = entryIds.every(
      (id) => typeof id === 'string' && id.startsWith(SPEECH_ENTRY_ID_PREFIX),
    );
    if (allSpeech) excluded.add(normalizeProviderKey(providerId));
  }
  return excluded;
}

/**
 * 从两份**已解析**的配置里挑出「已配置密钥 + 声明能读图」的模型。
 * 纯函数，便于单测。
 *
 * @param excludeProviders 需要整 provider 排除的归一化 provider key
 *   （例：语音识别条目 —— 它们的 `input` 来自 fail-open，不是真能读图）。
 */
export function selectConfiguredVisionModels(
  modelsJson: unknown,
  credentialProviders: ReadonlySet<string>,
  excludeProviders: ReadonlySet<string> = new Set(),
): ConfiguredVisionModel[] {
  const providers = (modelsJson as ModelsJsonLike | undefined)?.providers;
  if (!providers || typeof providers !== 'object') return [];
  const result: ConfiguredVisionModel[] = [];
  for (const [providerId, provider] of Object.entries(providers)) {
    if (!provider || typeof provider !== 'object') continue;
    if (!credentialProviders.has(normalizeProviderKey(providerId))) continue;
    if (excludeProviders.has(normalizeProviderKey(providerId))) continue;
    const models = Array.isArray(provider.models) ? provider.models : [];
    for (const model of models) {
      const id = typeof model?.id === 'string' ? model.id : '';
      const input = Array.isArray(model?.input) ? model.input : [];
      if (!id) continue;
      if (!input.includes('image')) continue;
      result.push({ provider: providerId, id });
    }
  }
  return result;
}

function readJsonQuietly(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, 'utf-8'));
  } catch {
    return undefined;
  }
}

/**
 * 读本机配置，返回「已配置密钥 + 声明能读图」的模型清单（最多用于提示词展示）。
 *
 * @param configHome 覆盖配置目录（测试注入临时目录；缺省 `~/.clawdao`）。
 */
export function readConfiguredVisionModels(configHome?: string): ConfiguredVisionModel[] {
  const home = configHome ?? getClawdaoConfigHome();
  const modelsJson = readJsonQuietly(resolve(home, 'models.json'));
  const authJson = readJsonQuietly(resolve(home, 'auth.json')) as AuthJsonLike | undefined;
  const credentials = new Set<string>(
    Object.keys(authJson && typeof authJson === 'object' ? authJson : {}).map(normalizeProviderKey),
  );
  if (credentials.size === 0) return [];
  const aliasesJson = readJsonQuietly(resolve(home, 'models.aliases.json'));
  return selectConfiguredVisionModels(
    modelsJson,
    credentials,
    selectSpeechOnlyProviders(aliasesJson),
  );
}
