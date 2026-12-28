/**
 * utils/ime.ts — 输入法回车守卫。
 *
 * 组字(拼音)过程中按回车 = 输入法「确认候选词」,不是「发送消息」。
 * 只判 `e.nativeEvent.isComposing` 挡不住:macOS 的 WKWebView(Tauri 外壳)
 * 在组字期间这一位**仍是 false**(1.0.30-rc1 上 搜狗/系统拼音 都复现),
 * 于是半成品拼音被当成消息发出去。用户 2026-09-15 截图复现:
 * 打 "tjibde" 按回车 → 会话里出现一条 "增加的，tjibde"。
 *
 * 这里同时看四个信号,命中任意一个就当「输入法回车」挡掉:
 *   1. isComposing   —— 标准字段(Chrome / Firefox / 新版 WebKit)
 *   2. keyCode 229   —— IME 吃掉按键时 WebKit/Blink 给的哨兵值
 *   3. composing     —— 自己记账:compositionstart 来过、compositionend 没来
 *   4. 刚 compositionend —— WebKit 可能先派发 compositionend,再派发这次回车
 *
 * 全局只挂一次 composition 监听(同一时刻只有一个输入框有焦点),所以任何
 * textarea 的 Enter 分支直接 `if (isImeEnter(e)) return;` 就行,不用各自接线。
 */

let composing = false;
let endedAt = 0;

/**
 * compositionend 之后的静默窗口。第 4 条只能靠时间判断,而「回车选词 →
 * 再回车发送」是中文用户的高频连招,窗口太大会把第二次回车也吞掉。
 * 150ms 是折中:同一次按键里 compositionend → keydown 通常 < 10ms,
 * 人手连按两次回车基本 > 200ms。误吞只是「没发出去,再按一次」,
 * 误放是把半成品拼音发给 LLM —— 所以宁可偏大。
 */
const GRACE_MS = 150;

if (typeof document !== 'undefined') {
  document.addEventListener(
    'compositionstart',
    () => {
      composing = true;
    },
    true,
  );
  document.addEventListener(
    'compositionend',
    () => {
      // 标志位延到下一个 macrotask 才清:同一次回车若先派发 compositionend
      // 再派发 keydown,两者在同一个 task 里,那个 keydown 还得看得见
      // composing=true。
      setTimeout(() => {
        composing = false;
      }, 0);
      endedAt = Date.now();
    },
    true,
  );
}

type KeyEventLike = KeyboardEvent | { nativeEvent: KeyboardEvent };

/** 这次 keydown 是不是输入法在组字(或刚组完字)时发出的。 */
export function isImeEnter(e: KeyEventLike): boolean {
  const ev = 'nativeEvent' in e ? e.nativeEvent : e;
  if (!ev) return false;
  if (ev.isComposing) return true;
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- IME 哨兵值只有 keyCode 能给
  if (ev.keyCode === 229) return true;
  if (composing) return true;
  return Date.now() - endedAt < GRACE_MS;
}

/** 单测用:重置模块级状态。 */
export function __resetImeState(): void {
  composing = false;
  endedAt = 0;
}
