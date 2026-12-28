/**
 * `server/model-ref.ts` —— provider 引用的**归一化**（wire id / 条目 id / 显示名）。
 *
 * ⭐ v1.0.33 / fix-52（真机取证：员工设置里选的是 DeepSeek，sidecar 却报
 * `Pinned model not found: api-llm-deepseek-…`，然后**静默沿用 kimi**）。
 *
 * ## 为什么需要
 *
 * 渲染层的 `ModelEntry.id`（`api-llm-deepseek-1792288322775`）与 sidecar /
 * `models.json` 认的 **wire provider id**（`deepseek`）是两个命名空间。
 * 历史上 `employees.model_provider` 两种都存过（真机同时存在），
 * 而 sidecar 只会按字面量去模型目录里找 ⇒ 条目 id 必然 miss。
 *
 * ## 别名从哪来（唯一真相）
 *
 * `/api/providers/sync` 由渲染层整份推送模型目录。`syncModelsJson` 顺手把
 * `{ <wireProviderId>: { entryIds, names } }` 写到 sidecar 自己的
 * `models.aliases.json`（**不塞进 models.json** —— 那是 SDK schema，
 * `syncModelsJson` 是白名单重建，未知键会被丢掉）。
 *
 * ⇒ 别名与目录**同源、同一次写入**，不会各写各的。
 *
 * ## 边界
 *
 * 解析不出来时**原样返回** —— 让 `resolvePinnedModel` 去报「找不到」，
 * 而不是在这里猜一个（猜错 = 又一次静默用错模型）。
 *
 * @module server/model-ref
 */

import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { getClawdaoConfigHome } from './paths';

/** 别名表的一行。 */
export interface ProviderAlias {
  /** 渲染层 ModelEntry id（历史落库形态之一）。 */
  entryIds: string[];
  /** 显示名（用户看到的名字，容忍括号/空格差异）。 */
  names: string[];
}

export interface AliasFile {
  providers: Record<string, ProviderAlias>;
}

const ALIAS_FILENAME = 'models.aliases.json';

/** 别名文件的绝对路径（测试可注入 configHome）。 */
export function getAliasFilePath(configHome?: string): string {
  return resolve(configHome ?? getClawdaoConfigHome(), ALIAS_FILENAME);
}

let _cache: { key: string; at: number; data: AliasFile } | null = null;

/** 读别名表（按 mtime + 路径缓存；文件不存在 = 空表）。 */
export function readAliasFile(configHome?: string): AliasFile {
  const file = getAliasFilePath(configHome);
  let key = 'missing';
  try {
    // ⚠️ 先 stat 再决定读不读：`resolveProviderRef` 在每次 pin 解析时都会
    //   被调用 ⇒ 每轮同步读一个文件是没必要的 IO。别名文件很小，
    //   mtime + size 足以判定「没变」。
    const st = statSync(file);
    key = `${file}:${st.mtimeMs}:${st.size}`;
    if (_cache && _cache.key === key) return _cache.data;
    const raw = readFileSync(file, 'utf-8');
    const parsed = JSON.parse(raw) as AliasFile;
    const data: AliasFile = {
      providers: parsed && typeof parsed.providers === 'object' && parsed.providers ? parsed.providers : {},
    };
    _cache = { key, at: Date.now(), data };
    return data;
  } catch {
    if (_cache && _cache.key === key) return _cache.data;
    const data: AliasFile = { providers: {} };
    _cache = { key, at: Date.now(), data };
    return data;
  }
}

/** 测试用：清缓存。 */
export function _resetAliasCacheForTests(): void {
  _cache = null;
}

function normName(value: string): string {
  return value.toLowerCase().replace(/[()]/g, '').replace(/\s+/g, '');
}

/**
 * 把任意形态的 provider 引用归一成 **wire provider id**。
 *
 * 顺序（与渲染层 `providerMatchesEntry` 的容忍度一致）：
 *   ① 本身就是已知 provider id ⇒ 原样
 *   ② 命中某个 provider 的 `entryIds` ⇒ 换成该 provider id
 *   ③ 归一化后命中显示名 ⇒ 换成该 provider id
 *   ④ 都不是 ⇒ 原样返回（由调用方报错）
 */
export function resolveProviderRef(ref: string, configHome?: string): string {
  if (!ref) return ref;
  const aliases = readAliasFile(configHome).providers;
  if (aliases[ref]) return ref;
  for (const [providerId, meta] of Object.entries(aliases)) {
    if (meta?.entryIds?.includes(ref)) return providerId;
  }
  const nref = normName(ref);
  if (nref) {
    for (const [providerId, meta] of Object.entries(aliases)) {
      if (meta?.names?.some((n) => normName(n) === nref)) return providerId;
    }
  }
  return ref;
}
