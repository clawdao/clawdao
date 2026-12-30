/**
 * apps/project/services/projectSlug.ts —— 应用目录语义 slug 规则（plan 200 W5）
 *
 * 规则：2–29 位，仅小写字母 / 数字 / 连字符，首字符必须是字母或数字；
 * 重名拒绝。**只对新建应用生效**，不迁移既有目录（plan 200 §0.3）。
 *
 * 中文等非 ASCII 名称无法生成语义 slug 时，回退为既有目录命名
 * （`name.replace(/\s+/g, '-')`），保持历史行为与既有路径分隔符守卫兼容。
 */

export const APP_SLUG_MIN = 2;
export const APP_SLUG_MAX = 29;
export const APP_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

export interface AppSlugValidation {
  ok: boolean;
  reason?: string;
}

/**
 * 校验应用目录 slug。
 *
 * @param slug 用户输入（会先 trim）
 * @param existing 已存在的目录名 / slug 列表（重名拒绝）
 */
export function validateAppSlug(
  slug: string,
  existing: readonly string[] = [],
): AppSlugValidation {
  const raw = String(slug ?? '').trim();
  if (!raw) return { ok: false, reason: '应用目录标识不能为空' };
  if (raw.length < APP_SLUG_MIN) {
    return { ok: false, reason: `应用目录标识至少 ${APP_SLUG_MIN} 个字符` };
  }
  if (raw.length > APP_SLUG_MAX) {
    return { ok: false, reason: `应用目录标识不能超过 ${APP_SLUG_MAX} 个字符` };
  }
  if (/[A-Z]/.test(raw) || /\s/.test(raw)) {
    return { ok: false, reason: '只能使用小写字母、数字和连字符（不允许大写或空格）' };
  }
  if (!APP_SLUG_PATTERN.test(raw)) {
    return { ok: false, reason: '只能使用小写字母、数字和连字符，且以字母或数字开头' };
  }
  if (existing.some((name) => String(name ?? '').trim() === raw)) {
    return { ok: false, reason: '该应用目录标识已存在，请换一个' };
  }
  return { ok: true };
}

/** 从应用名称推导语义 slug（非 ASCII 名称返回空串，由调用方回退）。 */
export function suggestAppSlug(name: string): string {
  return String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, APP_SLUG_MAX);
}

/**
 * 新建应用时决定本地文件夹名：
 * - 显式给的 slug 合法 ⇒ 用 slug；
 * - 否则从名称推导的 slug 合法 ⇒ 用推导值；
 * - 否则回退到既有规则 `name.replace(/\s+/g, '-')`（中文名保持原样）。
 */
export function deriveAppFolderName(name: string, explicitSlug?: string): string {
  const explicit = String(explicitSlug ?? '').trim();
  if (explicit) return explicit;
  const suggested = suggestAppSlug(name);
  if (validateAppSlug(suggested).ok) return suggested;
  return String(name ?? '').trim().replace(/\s+/g, '-') || 'app';
}
