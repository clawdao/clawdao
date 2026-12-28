/**
 * deckDetect.ts —— 「这份 HTML 是不是**幻灯片 deck**」的判定（fix-48）。
 *
 * ## 为什么要有这个判定
 *
 * slide-editor 的契约是「**`.slide` 是顶层兄弟节点**」（`docs/EDITOR_CONTRACT.md`）。
 * ⇒ 一份**没有 `.slide`** 的普通 HTML（落地页、看板、报表）交给它，
 *   `enable()` 会找到 **0 页** ⇒ 编辑器**什么也编辑不了**。
 *
 * ⇒ ClawDao 按**文档类型分治**：
 *   | 文档类型 | 用哪个编辑器 |
 *   |---|---|
 *   | deck（有 `.slide`） | **slide-editor 画布编辑**（直接在页面上点选/拖动/改字） |
 *   | 普通 HTML | fix-47 的**属性检视面板**（文本/图片/视频/背景色，走源码解析） |
 *
 * ## 判定为什么看 `class` 而不是 `.slide` 的数量
 *
 * 只看源码里的 `<section class="slide">` 会漏掉「类名拼在前面/后面」的情况
 * （`class="bg-deep slide active"`、`class="slide"` 单类名…）
 * ⇒ 这里扫的是**所有 `class` 属性值**里的 `slide` 这个**词**。
 *
 * ⭐ 用**词边界**匹配 ⇒ `slides` / `slide-title` / `my-slide` 都**不算**
 * （`\bslide\b` 要求 `slide` 两侧不是单词字符）。
 */

const CLASS_ATTR_RE = /<[^>]*?\bclass\s*=\s*("([^"]*)"|'([^']*)')/gi;

/** 取一个 class 属性值里的全部类名。 */
function classesOf(value: string): string[] {
  return value
    .split(/\s+/)
    .map((c) => c.trim())
    .filter(Boolean);
}

/**
 * 这份 HTML 是不是 deck（存在 `.slide` 元素）。
 *
 * ⭐ 只看**元素上的 class 属性** ⇒ CSS 里写了 `.slide{…}` 但没有对应元素的
 * 页面**不算** deck（那种页面交给 slide-editor 反而什么也编辑不了）。
 */
export function isDeckHtml(html: string): boolean {
  if (!html || typeof html !== 'string') return false;
  CLASS_ATTR_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CLASS_ATTR_RE.exec(html)) !== null) {
    const value = m[2] ?? m[3] ?? '';
    if (classesOf(value).some((c) => c === 'slide')) return true;
  }
  return false;
}
