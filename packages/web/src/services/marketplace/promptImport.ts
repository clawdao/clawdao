/**
 * promptImport.ts — 把市场里的「提示词」资产落进用户提示词库
 *
 * v1.0.32 / plan 069
 *
 * ## 为什么落库而不是只复制到剪贴板
 *
 * 提示词是 6 类里唯一**没有文件形态**的资产 —— 没有安装目录、没有进程。
 * 所以它的「装」既不是下载也不是注册，就是**这段文本进入我的工具箱**。
 * 只复制到剪贴板等于「装完还得再去市场拿一次」，闭环是断的。
 *
 * ## 变量怎么办
 *
 * 市场资产里带 `{{变量}}` 的（= 原「模板」那类）**不在这里填**：
 * 填值是「用」的动作，发生在用户点开模板、准备插入输入框的那一刻。
 * 落地只负责把它连同变量清单**完整存下来**。
 *
 * ⚠️ 所以本文件只做「存」+「复制」，绝不代用户填值 ——
 *   代填就等于替他决定这次要生成什么。
 */

import {
  extractVariables,
  saveUserPrompt,
  copyPromptToClipboard,
  type UserPromptTemplate,
} from './promptLibrary';
import type { MarketplaceSnapshot } from './marketplaceTransfer';

export type PromptImportResult =
  | {
      ok: boolean;
      message: string;
      title: string;
      variables: string[];
      replaced: boolean;
    };

/** 从 snapshot 里取出一个可存库的模板；形状不对就说清哪里不对 */
export function readPrompt(snapshot: MarketplaceSnapshot): {
  prompt?: UserPromptTemplate;
  problems: string[];
} {
  if (snapshot.assetType !== 'prompt') {
    return { problems: [`这是个「${snapshot.assetType}」资产，不是提示词`] };
  }
  const payload = snapshot.payload as
    | { title?: string; description?: string; category?: string; prompt?: string }
    | null;
  if (!payload || typeof payload !== 'object') {
    return { problems: ['正文不是对象'] };
  }
  const text = typeof payload.prompt === 'string' ? payload.prompt : '';
  if (!text.trim()) {
    return { problems: ['正文里没有 prompt 文本'] };
  }
  return {
    problems: [],
    prompt: {
      id: '',
      title: (payload.title || snapshot.name || '未命名提示词').slice(0, 80),
      description: payload.description || '',
      category: payload.category || 'writing',
      prompt: text,
      source: 'market',
    },
  };
}

/**
 * 落地：存进提示词库 + 顺带复制一份到剪贴板。
 *
 * 复制是**附加**而非替代 —— 用户点「插入到输入框」的预期多半就是
 * 「这段话现在就在我手上」。但**存库才是真正的闭环**，两者都做。
 */
export async function importPromptSnapshot(
  snapshot: MarketplaceSnapshot,
  name: string,
  originUuid?: string,
): Promise<PromptImportResult> {
  const { prompt, problems } = readPrompt(snapshot);
  if (problems.length > 0 || !prompt) {
    return {
      ok: false,
      message: `无法导入提示词「${name}」：${problems[0]}`,
      title: name,
      variables: [],
      replaced: false,
    };
  }

  const variables = extractVariables(prompt.prompt);

  let saved;
  try {
    saved = await saveUserPrompt({ ...prompt, originUuid });
  } catch (err: any) {
    return {
      ok: false,
      message: `提示词库写入失败：${err?.message || '未知原因'}`,
      title: prompt.title,
      variables,
      replaced: false,
    };
  }

  // 复制失败不否定这次导入 —— 已经存进库了，值得让用户知道
  const copied = await copyPromptToClipboard(prompt.prompt);
  const tail = copied
    ? '；正文已复制到剪贴板'
    : '（复制到剪贴板失败，但已存入提示词库，可在「模板」里取用）';

  return {
    ok: true,
    message: `${saved.message}${tail}`,
    title: prompt.title,
    variables,
    replaced: saved.replaced,
  };
}
