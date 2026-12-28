/**
 * services/stt-punctuation.ts —— 浏览器语音识别的**轻量标点还原**
 * （v1.0.37 / plan 150）。
 *
 * ── 为什么需要它 ──────────────────────────────────────────────────────────
 *
 * 用户报（2026-11-25）：「默认的浏览器语音识别**没有标点符号**」。
 *
 * 取证：Chrome / Edge 的 Web Speech API **不输出标点**（尤其中文）——
 * 它只给一串没有标点的词。而本地模型（FunASR 的 `*-punc-*`、SenseVoice）
 * 自带标点模型 ⇒ 有标点。
 *
 * ⭐ 本模块的价值在于**零配置路径**：用户还没装本地模型时，
 *   浏览器识别是唯一能用的方案 ⇒ 不该连标点都没有。
 *
 * ── 边界（刻意保守）──────────────────────────────────────────────────────
 *
 * 本模块**不是**标点模型，是**规则**：
 *   - 只在**连接词**边界插逗号（然后 / 但是 / 所以 / 因为 …）；
 *   - 段末补句末标点（。/？）；
 *   - **已有标点一律不重复添加**；
 *   - **不臆造语气词**、不改字词、不删字。
 *
 * ⇒ 它的产出是「像样的断句」，不是「专业级标点」。
 *   真标点仍然要靠本地模型（那才是 SenseVoice / punc 的活）。
 *
 * 纯函数、零 DOM 依赖 ⇒ 可单测。
 */

/**
 * 中文里「开启了新分句」的连接词 ⇒ 在它**前面**断句。
 *
 * ⭐ 中文连接词几乎都是「引出后一个分句」的（然后 / 但是 / 所以 / 因为 …）
 *   ⇒ 逗号一律在**它前面**：我们先去吃饭**，**然后回家。
 */
const ZH_CONNECTIVE_BEFORE: readonly string[] = [
  // 引出后续分句
  '然后', '但是', '可是', '不过', '所以', '而且', '于是', '接着', '随后',
  '另外', '最后', '首先', '其次', '并且', '顺便', '结果', '接下来', '总之',
  // 引入条件 / 原因 / 转折的前置分句
  '因为', '如果', '虽然', '要是', '由于', '为了', '除了', '关于', '只要', '除非',
];

/**
 * 英文里「开启了新分句」的连接词 ⇒ 在它**前面**断句。
 *
 * ⭐ 刻意**不含** `and` —— 英文里 and 前面通常不加逗号
 *   （"we should go and eat"，不是 "we should go, and eat"）。
 */
const EN_CONNECTIVE_BEFORE: readonly string[] = [
  'but', 'however', 'therefore', 'then', 'because', 'if', 'although', 'unless', 'since', 'while',
];

/** 句末标点（已经以这些结尾 ⇒ 不再补）。 */
const TERMINAL_PUNCTUATION = /[。！？；，、…!?;,.]["'”’)\]】》]*$/;

/** 中文疑问语气词（句末）⇒ 句末用 `？` 而不是 `。`。 */
const ZH_QUESTION_TAIL = /[吗呢吧么]$/;

/**
 * 中文疑问词（出现在句中也可以）⇒ 句末用 `？`。
 *
 * ⭐ 为什么不能只看句末语气词：中文疑问句的疑问词常在**中间**
 *   （「明天**几点**开会」「这个**怎么**做」）⇒ 只看句尾会漏判一大半。
 */
const ZH_QUESTION_WORDS: readonly string[] = [
  '什么', '怎么', '为什么', '哪里', '哪儿', '多少', '几点', '如何', '哪个', '哪些',
  '谁', '是否', '能否', '可不可以', '有没有', '是不是', '会不会', '要不要',
];

/** 英文疑问词（句首 ⇒ 句末用 `?`）。 */
const EN_QUESTION_HEAD = /^(what|who|where|when|why|how|which|is|are|do|does|did|can|could|will|would|should)\b/i;

/** 语言判定：中文（含繁体）走中文规则，其余走英文规则。 */
function isChinese(language: string | undefined): boolean {
  if (!language) return true;
  return /^(zh|cmn)/i.test(language);
}

/**
 * 段内插逗号（中文）。
 *
 * ⭐ 只在**连接词边界**切 ⇒ 不会把普通词组切碎。
 */
function punctuateZhSegment(text: string): string {
  return insertCommaBefore(text, ZH_CONNECTIVE_BEFORE, '，');
}

/**
 * 在连接词**前面**插逗号。
 *
 * @param sep 插入的分隔符（中文 `，` / 英文 `, `）。
 */
function insertCommaBefore(text: string, words: readonly string[], sep: string): string {
  let out = text;
  let from = 0;
  for (const word of words) {
    for (;;) {
      const idx = out.indexOf(word, from);
      if (idx === -1) break;
      from = idx + word.length;

      const before = out.slice(0, idx).replace(/\s+$/, '');
      const after = out.slice(idx + word.length);
      // 句首 / 句末的连接词不构成「分句边界」。
      if (!before.trim() || !after.trim()) continue;
      // 紧邻已有标点 ⇒ 不重复插。
      if (/[，,。！？；、…!?;]$/.test(before)) continue;
      if (/^[，,。！？；、…!?;]/.test(after)) continue;

      out = `${before}${sep}${word}${after}`;
      from = idx + sep.length + word.length;
    }
  }
  return out;
}

/**
 * 给**一段**识别结果补标点。
 *
 * @param segment 一段文本（Web Speech 的一个 final result）。
 * @param language BCP-47 语言标签（`zh-CN` / `en-US` …）；缺省按中文处理。
 */
export function punctuateSegment(segment: string, language?: string): string {
  const text = (segment ?? '').trim();
  if (!text) return '';

  const zh = isChinese(language);

  // 英文：句首大写（Chrome 有时给全小写）。
  const body = zh ? text : capitalizeFirst(text);

  // 已有句末标点 ⇒ 只补段内逗号，不重复加句末标点。
  const hasTerminal = TERMINAL_PUNCTUATION.test(body);
  const inner = zh ? punctuateZhSegment(body) : punctuateEnSegment(body);

  if (hasTerminal) return inner;

  if (zh) {
    return isChineseQuestion(inner) ? `${inner}？` : `${inner}。`;
  }
  return EN_QUESTION_HEAD.test(inner) ? `${inner}?` : `${inner}.`;
}

/** 中文疑问句判定：句末语气词 **或** 句中疑问词。 */
function isChineseQuestion(text: string): boolean {
  if (ZH_QUESTION_TAIL.test(text)) return true;
  return ZH_QUESTION_WORDS.some((w) => text.includes(w));
}

/** 英文段内插逗号。 */
function punctuateEnSegment(text: string): string {
  let out = text;
  for (const word of EN_CONNECTIVE_BEFORE) {
    out = insertCommaBeforeEn(out, word);
  }
  return out;
}

/**
 * 英文连接词边界插逗号（英文用 `, ` 而不是 `，`）。
 *
 * ⭐ 必须落在**词边界**上 ⇒ "but" 不能命中 "butter"。
 */
function insertCommaBeforeEn(text: string, word: string): string {
  let out = text;
  let from = 0;
  for (;;) {
    const idx = out.toLowerCase().indexOf(word, from);
    if (idx === -1) break;
    from = idx + word.length;

    // 词边界：前后不能是字母/数字。
    const prev = idx > 0 ? out[idx - 1] : ' ';
    const next = out[idx + word.length] ?? ' ';
    if (/[a-z0-9]/i.test(prev) || /[a-z0-9]/i.test(next)) continue;

    const before = out.slice(0, idx).replace(/\s+$/, '');
    const after = out.slice(idx + word.length);
    if (!before.trim() || !after.trim()) continue;
    if (/[,.!?;]$/.test(before)) continue;
    if (/^[,.!?;]/.test(after)) continue;

    out = `${before}, ${word}${after}`;
    from = idx + word.length + 2;
  }
  return out;
}

/** 首字母大写（英文）。 */
function capitalizeFirst(text: string): string {
  if (!text) return text;
  return text[0].toUpperCase() + text.slice(1);
}

/**
 * 判断一段识别结果**是否只有标点/空白**（没有任何可读文字）。
 *
 * ⭐ v1.0.37 / plan 152 —— 为什么需要这个判据：
 *   SenseVoice 对**纯噪声**片段会输出一个孤零零的句号（`。`）。
 *   而本地路径曾经把每段结果**裸拼接**（`prev.transcript + text`）
 *   ⇒ 屏幕上就会出现 `「。当前的项目。是。」` 这种**开头带句号**的碎片
 *   （用户 2026-11-26 实测截图）。
 *
 * ⇒ 这类「只有标点」的结果直接丢弃，不进 transcript。
 *
 * @param text 一段识别结果（原始文本，不做任何 trim 之外的加工）。
 */
export function isPunctuationOnly(text: string | null | undefined): boolean {
  const raw = (text ?? '').trim();
  if (!raw) return true;
  // 去掉所有「非文字」字符后还有没有内容？
  // 覆盖：中日韩文字、拉丁字母、数字、emoji 之外的常见符号。
  const meaningful = raw.replace(
    /[\s\u3000\u00a0]|[\u2000-\u206f\u3000-\u303f\uff00-\uffef]|[.,!?;:'"()[\]{}<>/\\|`~@#$%^&*_+=\-–—…、。，！？；：「」『』《》（）【】〔〕·〜～]/g,
    '',
  );
  return meaningful.length === 0;
}

/**
 * 把 Web Speech 的**多段**结果拼成一段带标点的文本。
 *
 * @param segments 每个 final result 的 transcript（按顺序）。
 * @param language BCP-47 语言标签。
 *
 * ⭐ **为什么不逐段加句号**：Chrome 的 final result 是「引擎提交的一段」，
 *   粒度比句子细（可能在一个词中间断开）⇒ 逐段加句号会**凭空造出断句**
 *   （「你好」+「今天天气怎么样」→「你好。今天天气怎么样。」——那个句号是假的）。
 *   ⇒ 这里沿用既有行为：**先把各段原样连成一条**，再对**整条**做标点还原
 *   （连接词处断句 + 末尾补句末标点）。
 *
 * ⭐ 段间连接：中文**直接相连**（中文标点自带分句），英文用**空格**。
 */
export function punctuateTranscript(segments: readonly string[], language?: string): string {
  const zh = isChinese(language);
  const cleaned = (segments ?? [])
    .map((s) => (s ?? '').trim())
    .filter((s) => s.length > 0);
  if (cleaned.length === 0) return '';
  return punctuateSegment(zh ? cleaned.join('') : cleaned.join(' '), language);
}
