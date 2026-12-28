/**
 * promptLibrary.ts — 用户提示词库（v1.0.32 / plan 069）
 *
 * ## 为什么需要它
 *
 * `promptTemplateService.PROMPT_TEMPLATES` 是**硬编码常量**（8 条内置），没有持久化。
 * 那样「市场里下了一个提示词」只能复制到剪贴板 —— 用户下次还得再去市场找一次，
 * **闭环是断的**：装了就该留在那儿。
 *
 * 且 `PromptTemplatePicker.tsx:71` 的注释本就写着
 * 「v1.0.31+ 接远程 marketplace 后这里改成空、远程拉」——
 * 本文件就是那句话的前半截：先把**本地可存**这件事补上。
 *
 * ## 与内置模板的关系
 *
 * 内置 8 条是**只读基线**；本库存的是用户自己的（从市场导入的、编辑过的）。
 * 两者在 picker 里合并展示，本库的条目带「我的」标记。
 *
 * ⚠️ 不改 PROMPT_TEMPLATES 本身：那是 8 条写死的产品文案，
 *   改成可写会让「出厂模板」和「用户模板」混成一锅粥。
 */

import { localStore } from '../store';

const STORE_KEY = 'clawdao.promptLibrary.v1';

/** 与内置 `PromptTemplate` 同形，但 id 是本地的、source 标明来路 */
export interface UserPromptTemplate {
  id: string;
  category: string;
  title: string;
  description: string;
  /** 插入输入框的正文；带 `{{变量}}` 的由 UI 先填再插 */
  prompt: string;
  /** 'market' = 从「发现」市场导入；'local' = 用户自建 */
  source: 'market' | 'local';
  /** 导入时的市场资产 uuid，用于「更新」而非重复新增 */
  originUuid?: string;
  importedAt?: string;
}

/**
 * 读全部。
 *
 * ⚠️ store 读失败返回 null 是**既有行为**（LocalStoreService 内部吞异常并
 * console.error）。这里保持同样语义：读不到就是空库，不阻断调用方。
 */
export async function listUserPrompts(): Promise<UserPromptTemplate[]> {
  const raw = await localStore.getItem<unknown>(STORE_KEY);
  if (!Array.isArray(raw)) return [];
  return raw.filter(isUserPrompt);
}

/** 形状校验 —— store.bin 里的东西可能来自旧版本，不能盲信 */
function isUserPrompt(v: unknown): v is UserPromptTemplate {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.id === 'string' &&
    typeof p.title === 'string' &&
    typeof p.prompt === 'string' &&
    typeof p.category === 'string'
  );
}

async function writeAll(list: UserPromptTemplate[]): Promise<void> {
  await localStore.setItem(STORE_KEY, list);
}

export interface SaveResult {
  ok: boolean;
  /** 是否是「更新了已有条目」而不是「新增了一条」 */
  replaced: boolean;
  message: string;
}

/**
 * 存入一条（来自市场导入或自建）。
 *
 * ⚠️ 幂等：同一个 `originUuid` 再次导入时**更新**而不是堆一份。
 *   否则用户每从市场点一次「复制」就多一条重复模板，
 *   而 prompt 这类资产没有 uuid 之外的天然唯一键。
 */
export async function saveUserPrompt(
  input: Omit<UserPromptTemplate, 'id'> & { id?: string },
): Promise<SaveResult> {
  const list = await listUserPrompts();

  const dupIdx = input.originUuid
    ? list.findIndex((p) => p.originUuid === input.originUuid)
    : -1;

  if (dupIdx >= 0) {
    const prev = list[dupIdx];
    list[dupIdx] = {
      ...prev,
      ...input,
      id: prev.id,
      importedAt: new Date().toISOString(),
    } as UserPromptTemplate;
    await writeAll(list);
    return {
      ok: true,
      replaced: true,
      message: `已更新我的模板「${prev.title}」（同一条资产再次导入，不重复新增）`,
    };
  }

  const entry: UserPromptTemplate = {
    id: input.id || `user-prompt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    category: input.category,
    title: input.title,
    description: input.description || '',
    prompt: input.prompt,
    source: input.source,
    originUuid: input.originUuid,
    importedAt: new Date().toISOString(),
  };
  list.push(entry);
  await writeAll(list);
  return {
    ok: true,
    replaced: false,
    message: `已存进我的提示词库「${entry.title}」，在输入框点「模板」就能用到`,
  };
}

export async function removeUserPrompt(id: string): Promise<boolean> {
  const list = await listUserPrompts();
  const next = list.filter((p) => p.id !== id);
  if (next.length === list.length) return false;
  await writeAll(next);
  return true;
}

/**
 * 从正文里解析 `{{变量}}`。
 *
 * ⚠️ 必须与市场侧（`marketplaceTransfer` / 提示词详情页展示）**同一套判据**，
 *   否则会出现「市场说有 3 个变量，装进来填不了」的错位。
 *   当前约定：非空、去掉首尾空白后不含 `{`/`}`/`空白`。
 */
export function extractVariables(prompt: string): string[] {
  const out: string[] = [];
  const re = /\{\{\s*([^{}\s]+)\s*\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(prompt)) !== null) {
    const name = m[1].trim();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** 用用户填的值替换变量；未填的保留原样（用户看得见还差什么） */
export function fillVariables(
  prompt: string,
  values: Record<string, string>,
): string {
  return prompt.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (whole, name: string) => {
    const v = values[name];
    return v !== undefined && v !== '' ? v : whole;
  });
}

/** 复制到剪贴板（市场提示词的「复制」动作） */
export async function copyPromptToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    console.error('[promptLibrary] clipboard write failed:', err);
    return false;
  }
}
