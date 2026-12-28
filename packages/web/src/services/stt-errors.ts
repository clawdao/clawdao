/**
 * services/stt-errors.ts —— 转写失败的**人话**映射（v1.0.37 / plan 153）。
 *
 * ⭐ 为什么单独成文件：错误文案在 `useSTT` 里越堆越长，且它**不是** STT 的
 *   机制、只是一张映射表 ⇒ 按「职责」拆出去（coding-standards §1）。
 *
 * ⭐ 原样保留了 v1.0.34 / plan 097 的映射（用户看到的必须是「发生了什么 +
 *   怎么办」，而不是 `URL_NOT_ALLOWED: host-denylisted` 这种原始异常）。
 */

export interface SttErrorPresentation {
  /** 原始错误（进 `state.error`）。 */
  error: string;
  /** 界面上的状态文案。 */
  statusMessage: string;
}

/**
 * 把原始转写错误映射成「用户看得懂」的一对文案。
 */
export function presentTranscriptionError(raw: unknown): SttErrorPresentation {
  const error = raw instanceof Error ? raw.message : 'Transcription failed';
  let statusMessage = '识别失败';
  if (/本地 FunASR 服务未启动/.test(error)) {
    statusMessage = '本地模型未启动，请前往设置开启';
  } else if (/响应超时/.test(error)) {
    statusMessage = '本地模型响应超时';
  } else if (/被安全策略拦截/.test(error)) {
    // ⭐ v1.0.34：原始错误是 `URL_NOT_ALLOWED: host-denylisted`
    // ⇒ 对用户毫无意义 ⇒ 换成人话（真因见 stt.ts 的同款映射）。
    statusMessage = '本地服务地址被安全策略拦截';
  } else if (/api key|apikey|api_key/i.test(error)) {
    statusMessage = 'API Key 无效或缺失';
  } else if (/network|网络/i.test(error)) {
    statusMessage = '网络错误，请检查连接';
  }
  return { error, statusMessage };
}

/**
 * 浏览器语音识别（Web Speech API）的错误文案。
 *
 * ⭐ 桌面端（WKWebView）的 `service-not-allowed` 有**特定的**成因：
 *   WebKit 默认不向 WKWebView 宿主开放语音识别（WebKit Bug 239816）
 *   ⇒ 宿主必须在 Info.plist 声明 `NSSpeechRecognitionUsageDescription`。
 *   ⇒ 旧安装包会**一直**撞这句 ⇒ 提示要指向「更新应用」，
 *   而不是让用户去装一个本地模型。
 */
export function describeWebSpeechError(
  code: string,
  language: string,
  isTauri: boolean,
): { errorMessage: string; statusMessage: string } {
  let errorMessage = `Speech recognition error: ${code}`;
  let statusMessage = '语音识别出错';
  switch (code) {
    case 'service-not-allowed':
      errorMessage = isTauri
        ? '桌面端语音识别不可用（当前应用可能过旧，缺少语音识别权限声明）。请更新应用后重试，或在「设置 → 语音」改用本地模型 / 云端识别。'
        : '浏览器不支持语音识别（Safari 不支持此功能，Chrome 需要 HTTPS）。建议切换到本地模型或其它 Provider。';
      statusMessage = '服务不可用';
      break;
    case 'not-allowed':
    case 'permission-denied':
      errorMessage = '麦克风权限被拒绝。请在浏览器设置中允许麦克风访问。';
      statusMessage = '权限被拒绝';
      break;
    case 'network':
      errorMessage = '网络错误：无法连接到语音识别服务。请检查网络连接。';
      statusMessage = '网络错误';
      break;
    case 'aborted':
      return { errorMessage: '', statusMessage: '' };
    case 'audio-capture':
      errorMessage = '无法捕获音频。请检查麦克风是否正常工作。';
      statusMessage = '音频捕获失败';
      break;
    case 'bad-grammar':
      errorMessage = '语法错误：语音识别语法不受支持。';
      break;
    case 'language-not-supported':
      errorMessage = `语言 "${language}" 不受支持。请尝试其他语言。`;
      break;
  }
  return { errorMessage, statusMessage };
}
