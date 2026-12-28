/**
 * stage/hooks/__tests__/voiceTurnCeoWiring.test.ts —— 语音播报在 CEO 页的**接线守卫**
 *
 * ## 为什么是源码级守卫（而不是 renderHook）
 *
 * 与 `plan145-background-wake.test.ts` 同款理由：`useCeoChat` 的回合会打到真实网关，
 * renderHook 形态会把真网关拖进测试。
 *
 * ⇒ 行为的一半由 `useVoiceTurn.test.ts` 守（**任何到达的流都会播报**，含不是本回合
 *   发起的流，见 V12）；这里守的是「**流确实会到达**」这条链上的四个接点：
 *
 * | 守卫 | 接点 | 断了会怎样 |
 * |---|---|---|
 * | G1 | `useCeoChat` 暴露 `onStreamText` / `onStreamEnd` 并存 ref | 播报层收不到任何增量 |
 * | G2 | `text_delta` 在 `projectLiveEvent` **早退之前**转发 | 非正文帧 / `none` 帧会吃掉正文增量 |
 * | G3 | `onStreamEnd` 在 `finally` 里**无条件**调用 | 尾部残句永远不播；或被回合记账门控漏掉 |
 * | G4 | **派工回报的后台唤醒**走同一个 `_runSendCycle` | 异步回报只有点进会话才听得见 |
 * | G5 | `ceo-chat.tsx` 把两个回调接到 `useVoiceTurn` | 控制器与 hook 脱钩 |
 * | G6 | 播报期间麦克风是关的（`useSTT` 听 `avatar:speak` 立刻停） | barge-in 语义与回声防护失效 |
 * | G7 | 播报失败**上浮到 UI**（player → hook → 按钮 → ceo-chat 接线） | 失败又变回完全静默 |
 * | G8 | 播报**门控**（语音语境 + 听写保护）与 `thinking` **可恢复** | 打字消息被朗读；听写被 `avatar:speak` 掐断；入口卡死 |
 *
 * ⭐ 全部守卫**先剥注释**再匹配（`stripSourceComments`）—— 否则注释里提一句就算数，
 *   守卫恒绿、变异直接漏过（本仓已踩同款坑 3 次）。
 */
import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { stripSourceComments as stripComments } from '../../../test-utils/stripSourceComments';

const WEB_ROOT = resolve(__dirname, '../../../..');

function readStripped(rel: string): string {
  return stripComments(readFileSync(resolve(WEB_ROOT, 'src', rel), 'utf-8'));
}

const ceoChat = readStripped('stage/hooks/useCeoChat.ts');
const ceoChatView = readStripped('stage/components/ceo-chat.tsx');
const useSTT = readStripped('hooks/useSTT.ts');
const voiceTurn = readStripped('hooks/useVoiceTurn.ts');
const audioPlayer = readStripped('services/voice/audio-player.ts');

describe('G1 — useCeoChat 暴露播报回调并存 ref', () => {
  test('选项签名里有 onStreamText / onStreamEnd', () => {
    expect(ceoChat).toMatch(/onStreamText\?:\s*\(delta:\s*string\)\s*=>\s*void/);
    expect(ceoChat).toMatch(/onStreamEnd\?:\s*\(\)\s*=>\s*void/);
  });

  test('回调存进 ref（回合闭包永远读到最新值）', () => {
    expect(ceoChat).toMatch(/const onStreamTextRef = useRef\(options\.onStreamText\)/);
    expect(ceoChat).toMatch(/const onStreamEndRef = useRef\(options\.onStreamEnd\)/);
    // ⭐ 每次渲染都刷新 ref（否则回合里拿到的是首帧的旧回调）。
    expect(ceoChat).toMatch(/onStreamTextRef\.current = options\.onStreamText/);
    expect(ceoChat).toMatch(/onStreamEndRef\.current = options\.onStreamEnd/);
  });
});

describe('G2 — 正文增量在界面投影早退**之前**转发', () => {
  test('text_delta 转发排在 projectLiveEvent 之前', () => {
    const forward = ceoChat.indexOf("evt?.type === 'text_delta'");
    const project = ceoChat.indexOf('const effect = projectLiveEvent(evt)');
    const earlyReturn = ceoChat.indexOf("if (effect.kind === 'none') return;", forward);

    expect(forward).toBeGreaterThan(-1);
    expect(project).toBeGreaterThan(forward);
    expect(earlyReturn).toBeGreaterThan(forward);
  });

  test('只认正文帧：转发条件里带 typeof evt.text === "string"', () => {
    expect(ceoChat).toMatch(
      /if \(evt\?\.type === 'text_delta' && typeof evt\.text === 'string'\) \{\s*onStreamTextRef\.current\?\.\(evt\.text\);/,
    );
  });
});

describe('G3 — 回合结束无条件通知播报层', () => {
  test('onStreamEnd 在 finally 里，且紧邻上文没有 if 门控', () => {
    const idx = ceoChat.indexOf('onStreamEndRef.current?.();');
    expect(idx).toBeGreaterThan(-1);

    const before = ceoChat.slice(Math.max(0, idx - 600), idx);
    expect(before).toMatch(/finally\s*\{/);

    // ⭐ 「不受回合记账门控」：紧邻 200 字符内不得出现 `if (`。
    const immediate = ceoChat.slice(Math.max(0, idx - 200), idx);
    expect(immediate).not.toMatch(/if\s*\(/);
  });
});

describe('G4 — 派工回报的后台唤醒走同一个 _runSendCycle', () => {
  test('拓扑：_runSendCycle 定义 → onEvent（转发正文）→ 自动唤醒调用', () => {
    const cycleDef = ceoChat.indexOf('const _runSendCycle = useCallback(');
    const onEvent = ceoChat.indexOf('onEvent: (evt) =>');
    const wake = ceoChat.indexOf('buildWakePrompt(notice)');

    expect(cycleDef).toBeGreaterThan(-1);
    // ⭐ onEvent 在 _runSendCycle 内部（唯一一处）⇒ 走这个 cycle 的流都会被转发。
    expect(onEvent).toBeGreaterThan(cycleDef);
    expect(ceoChat.match(/onEvent:\s*\(evt\)\s*=>/g)).toHaveLength(1);
    // ⭐ 自动唤醒在 onEvent 之后，且它调用的是同一个 _runSendCycle。
    expect(wake).toBeGreaterThan(onEvent);
    const wakeCall = ceoChat.slice(Math.max(0, wake - 300), wake);
    expect(wakeCall).toMatch(/_runSendCycle\(/);
  });
});

describe('G5 — ceo-chat 把回调接到语音回合控制器', () => {
  test('onStreamText / onStreamEnd 桥到 feedStreamText / endStream', () => {
    expect(ceoChatView).toMatch(
      /onStreamText:\s*\(delta\)\s*=>\s*voiceTurnRef\.current\?\.feedStreamText\(delta\)/,
    );
    expect(ceoChatView).toMatch(/onStreamEnd:\s*\(\)\s*=>\s*voiceTurnRef\.current\?\.endStream\(\)/);
  });

  test('控制器被创建并把 ref 回填（打破声明顺序依赖）', () => {
    expect(ceoChatView).toMatch(/const voiceTurn = useVoiceTurn\(/);
    expect(ceoChatView).toMatch(/voiceTurnRef\.current = voiceTurn/);
  });

  test('麦克风唯一入口（模式开关 + 🎙）注入输入框动作条', () => {
    // ⭐ 2026-12-25 用户实测：「与下面的话筒按钮不是一条线…两个按钮的设计，不太好」
    //   ⇒ 入口搬进 `ChatInputActions.micSlot`（同一行），内置听写麦克风被替换掉。
    const actions = ceoChatView.indexOf('<ChatInputActions');
    expect(actions).toBeGreaterThan(-1);
    const slot = ceoChatView.indexOf('micSlot={', actions);
    expect(slot).toBeGreaterThan(actions);
    expect(slot - actions).toBeLessThan(400);

    expect(ceoChatView).toMatch(/<VoiceMicEntry/);
    expect(ceoChatView).toMatch(/onStart=\{handleMicStart\}/);
    expect(ceoChatView).toMatch(/onInterrupt=\{voiceTurn\.interrupt\}/);
  });

  test('ceo-chat 不再单独渲染 <VoiceTurnButton>（否则又是两个麦克风）', () => {
    expect(ceoChatView).not.toMatch(/<VoiceTurnButton/);
  });
});

describe('G6 — 播报期间麦克风是关的（barge-in 语义来源）', () => {
  test('useSTT 听到 avatar:speak 立刻停止聆听', () => {
    expect(useSTT).toMatch(/listen\('avatar:speak'/);
    const listen = useSTT.indexOf("listen('avatar:speak'");
    const stop = useSTT.indexOf('stopListeningRef.current();', listen);
    expect(stop).toBeGreaterThan(listen);
  });

  test('语音回合的播放器在开始念时发 avatar:speak、被打断时发 avatar:stop', () => {
    const turn = readStripped('hooks/useVoiceTurn.ts');
    expect(turn).toMatch(/emit\('avatar:speak'/);
    expect(turn).toMatch(/emit\('avatar:stop'\)/);
  });
});

/**
 * G7 —— 播报失败必须**上浮到 UI**。
 *
 * ⭐ 为什么单独一节：这条链有 4 个接点（player 的 `onError` → hook 的 `speechError`
 * → 按钮的 `speechError` prop → `ceo-chat.tsx` 的接线），任何一节断了行为测试都
 * 可能照样全绿（hook 单测看不到宿主接线，组件单测看不到宿主传不传），
 * 而用户侧的结局是同一个：**听不到声音，也不知道为什么**。
 */
describe('G7 — 播报失败上浮到 UI（4 个接点全在）', () => {
  test('player：三条失败路径都调 onError（浏览器原生报错 / 合成失败 / 静默空转）', () => {
    expect(audioPlayer.match(/options\.onError\?\.\(/g)).toHaveLength(3);
  });

  test('player：静默空转（无 start 直接 end）必须判失败 —— 真实浏览器取证', () => {
    expect(audioPlayer).toMatch(/let started = false;/);
    expect(audioPlayer).toMatch(/if \(!done && !started\) \{/);
    expect(audioPlayer).toMatch(/new Error\('浏览器语音合成未实际发声'\)/);
  });

  test('player：被打断后迟到的失败 / interrupted|canceled|cancelled 不上抛', () => {
    // 合成失败路径：必须先判 `done`（被打断 ⇒ 直接 return）再决定降级 / 上抛。
    expect(audioPlayer).toMatch(/if \(done\) return;/);
    expect(audioPlayer).toMatch(/options\.onError\?\.\(e, text\);/);
    // 浏览器原生路径：打断三态被正则排除。
    expect(audioPlayer).toMatch(
      /if \(!done && !\/\^\(interrupted\|canceled\|cancelled\)\$\/i\.test\(msg\)\) \{/,
    );
  });

  test('player：外部合成失败先降级到浏览器语音，降级不可用才上抛', () => {
    // ⭐ 真机取证（2026-12-25）：Edge TTS 握手 403 ⇒ 修复前整条「说 → 听回复」静默断掉。
    expect(audioPlayer).toMatch(/if \(isWebSpeechSynthesisSupported\(\)\) \{/);
    expect(audioPlayer).toMatch(/options\.onDegraded\?\.\(e, text\);/);
    // 降级与原生 provider **共用同一份**浏览器合成实现（单一机制，不许复制第二份）。
    expect(audioPlayer.match(/const playWithBrowserSpeech = \(\): void => \{/g)).toHaveLength(1);
    expect(audioPlayer.match(/speakWithWebSpeech\(/g)).toHaveLength(1);
  });

  test('hook：播放器带 onError，并把它落成 speechError state', () => {
    expect(voiceTurn).toMatch(/onError:\s*\(error, text\)\s*=>\s*\{/);
    expect(voiceTurn).toMatch(/setSpeechError\(/);
    // 返回值必须把 speechError 暴露出去（否则宿主拿不到）。
    expect(voiceTurn).toMatch(/\n\s*speechError,\n/);
  });

  test('hook：新回合 start() 与 interrupt() 都会清空上一回合的提示', () => {
    const startIdx = voiceTurn.indexOf('const start = useCallback');
    const interruptIdx = voiceTurn.indexOf('const interrupt = useCallback');
    expect(startIdx).toBeGreaterThan(-1);
    expect(interruptIdx).toBeGreaterThan(-1);

    const startBody = voiceTurn.slice(startIdx, interruptIdx);
    const interruptBody = voiceTurn.slice(interruptIdx, voiceTurn.indexOf('const feedStreamText'));
    expect(startBody).toMatch(/setSpeechError\(null\)/);
    expect(interruptBody).toMatch(/setSpeechError\(null\)/);
  });

  test('ceo-chat：失败提示行由 <VoiceTurnError> 渲染在输入框上方', () => {
    // ⭐ 入口搬进动作条（shrink-0）后，按钮不再自带错误行（否则两处各画一份 / 撑爆那一行）。
    expect(ceoChatView).toMatch(/<VoiceTurnError message=\{voiceTurn\.speechError\}/);
  });

  test('ceo-chat：降级提示（非故障）单独渲染', () => {
    expect(ceoChatView).toMatch(/data-testid="voice-turn-notice"/);
    expect(ceoChatView).toMatch(/\{voiceTurn\.speechNotice \?/);
  });
});

/**
 * G8 —— 播报**门控**与入口**可恢复**。
 *
 * ⭐⭐ 为什么单独一节（2026-12-25 复核发现的两处真实缺陷）：
 *   ① 修复前 `ceo-chat` 把 `onStreamText` **无条件**接到播报层 ⇒ 打字发的消息、排队消息、
 *      无关后台回复全被朗读；而每句播报 `emit('avatar:speak')` ⇒ `useSTT` 立刻 `stopListening()`
 *      ⇒ **用户正在输入框听写时被中途掐断**（违背「语音输入完整」）。
 *   ② 修复前 `endStream()` 只在 `prev === 'speaking'` 时回收 phase ⇒ 回复里没有正文增量
 *      （纯工具 / 报错 / 空回复）时永远卡在 `thinking`，而该阶段**不渲染任何按钮** ⇒ 入口不可恢复。
 *   ③ 修复前 `endStream()` 一律把 phase 收回 idle，**不管队列还在不在播** ⇒ 真实浏览器
 *      取证：一段回复播了约 20 秒，入口在第一句刚开始播时就回到 idle ⇒ 整段播报期间
 *      看不见「正在播报…」也点不到「打断」。
 */
describe('G8 — 播报门控 + thinking 可恢复', () => {
  test('hook：两条门控都在（语音语境 + 听写保护）', () => {
    expect(voiceTurn).toMatch(/if \(!armedRef\.current\) return;/);
    // ⭐ plan 197 §29 修订：门控 2 只保护「听写入口」开的麦 —— 语音回合自己的
    //   聆听（selfListeningRef）允许播报压着播（barge-in 语义）。
    expect(voiceTurn).toMatch(
      /if \(sttRef\.current\.isListening && !selfListeningRef\.current\) return;/,
    );
  });

  test('hook：语音语境由自动发送置位；disarm 对外暴露', () => {
    expect(voiceTurn).toMatch(/armedRef\.current = true;/);
    expect(voiceTurn).toMatch(/const disarm = useCallback\(/);
    expect(voiceTurn).toMatch(/\n\s*disarm,\n/);
  });

  test('hook：endStream 回收 phase —— 队列还在播时**保持 speaking**（真实取证）', () => {
    // ⭐ 2026-12-25 真实浏览器取证：一段 5 句的回复播了约 20 秒，而 `endStream()`
    //   在第一句刚开始播时就把 phase 收回 idle ⇒ 整段播报期间用户看不见「正在播报…」
    //   也点不到「打断」。
    expect(voiceTurn).toMatch(
      /const stillSpeaking = queueRef\.current\?\.state\(\)\.isSpeaking === true;/,
    );
    expect(voiceTurn).toMatch(/return stillSpeaking \? 'speaking' : 'idle';/);
    // 队列排空时由订阅回调收回 idle，且**绝不能**覆盖 listening（用户已开新回合）。
    expect(voiceTurn).toMatch(/if \(!state\.isSpeaking && drainingRef\.current\)/);
    expect(voiceTurn).toMatch(
      /setPhase\(\(prev\) => \(prev === 'speaking' \? 'idle' : prev\)\);/,
    );
  });

  test('hook：非语音语境仍然无条件回收（入口可恢复）', () => {
    expect(voiceTurn).toMatch(
      /setPhase\(\(prev\) => \(prev === 'listening' \? prev : 'idle'\)\);/,
    );
  });

  test('ceo-chat：打字发送 + 「立即发送」排队消息都要 disarm（共 2 处）', () => {
    const hits = ceoChatView.match(/voiceTurnRef\.current\?\.disarm\(\)/g) ?? [];
    expect(hits).toHaveLength(2);

    // ⭐ 第一处必须紧挨在 handleSend 的 `send(` 之前（否则打字发送仍会播报）。
    const first = ceoChatView.indexOf('voiceTurnRef.current?.disarm()');
    expect(ceoChatView.slice(first, first + 200)).toMatch(/\n\s*send\(/);
  });

  test('按钮：thinking 阶段必须渲染可点的「取消等待」', () => {
    const button = readStripped('stage/components/VoiceTurnButton.tsx');
    const thinking = button.indexOf("phase === 'thinking'");
    expect(thinking).toBeGreaterThan(-1);

    const branch = button.slice(thinking, button.indexOf("phase === 'speaking'"));
    expect(branch).toMatch(/取消等待/);
    expect(branch).toMatch(/onClick=\{onInterrupt\}/);
  });

  test('按钮：speaking 阶段必须同时给「打断」与**一步 barge-in**', () => {
    // ⭐ speaking 现在会一直保持到队列播完（见上一条）⇒ 这一段是用户整段播报期间
    //   唯一能看到的控件：既要能只停（打断），也要能一步接话（打断并说话）。
    const button = readStripped('stage/components/VoiceTurnButton.tsx');
    const speaking = button.indexOf("phase === 'speaking'");
    expect(speaking).toBeGreaterThan(-1);

    const branch = button.slice(speaking, button.indexOf('data-testid="voice-turn-start"'));
    expect(branch).toMatch(/onClick=\{onInterrupt\}/);
    expect(branch).toMatch(/data-testid="voice-turn-barge-in"/);
    expect(branch).toMatch(/onClick=\{onStart\}/);
  });
});

/**
 * G9 —— 麦克风**唯一入口**（2026-12-25 用户实测后的收敛）。
 *
 * ⭐⭐ 用户截图批注：「与下面的话筒按钮不是一条线，是不是分叉了？两个按钮的设计，不太好」。
 * 收敛后：输入框动作条里只有 **一个 🎙 + 模式开关**（默认「对话」），
 * 聆听 UI 由**录音条**统一接管（两种模式共用，✓/✕ 语义按模式接线）。
 */
describe('G9 — 麦克风唯一入口 + 录音条按模式接线', () => {
  test('ceo-chat：麦克风入口通过 micSlot 注入，语音回合回调接线完整', () => {
    expect(ceoChatView).toMatch(/<VoiceMicEntry/);
    expect(ceoChatView).toMatch(/mode=\{voiceMode\}/);
    expect(ceoChatView).toMatch(/onModeChange=\{setVoiceMode\}/);
    expect(ceoChatView).toMatch(/phase=\{voiceTurn\.phase\}/);
  });

  test('ceo-chat：默认模式是「对话」（纯语音交互是主路径）', () => {
    expect(ceoChatView).toMatch(/useState<VoiceMicMode>\('dialog'\)/);
  });

  test('ceo-chat：录音条 ✓/✕ 按模式接线（对话 ⇒ 自动发送；听写 ⇒ 只落字）', () => {
    expect(ceoChatView).toMatch(/const dialog = voiceMode === 'dialog';/);
    expect(ceoChatView).toMatch(
      /onCancel: \(\) => \(dialog \? voiceTurnCancel\(\) : stt\.cancelListening\(\)\)/,
    );
    expect(ceoChatView).toMatch(
      /onFinish: \(\) => \(dialog \? voiceTurnFinish\(\) : stt\.stopListening\(\)\)/,
    );
  });

  test('入口组件：全双工态显示结束按钮；聆听中不画麦克风（录音条接管），thinking/speaking 与模式无关', () => {
    const entry = readStripped('stage/components/VoiceMicEntry.tsx');
    expect(entry).toMatch(/if \(omniActive\)/);
    expect(entry).toMatch(/\} else if \(phase === 'thinking' \|\| phase === 'speaking'\)/);
    expect(entry).toMatch(/\} else if \(phase === 'listening'\) \{/);
    // 忙碌判定（全双工 / 聆听 / 收尾 / 回合进行中）→ 模式开关禁用。
    expect(entry).toMatch(
      /const busy = omniActive \|\| stt\.isListening \|\| stt\.isProcessing \|\| phase !== 'idle';/,
    );
  });

  test('动作条：micSlot 存在时不渲染内置麦克风（不许两个麦克风）', () => {
    const actions = readStripped('components/common/ChatInputActions.tsx');
    expect(actions).toMatch(/\{micSlot \?\? <VoiceMicButton stt=\{stt\} labels=\{labels\} \/>\}/);
  });
});

/**
 * G10 —— 对话 / 对讲机模式：停顿即说完、自动发送（2026-12-25 批注；§27 两段式修正）。
 *
 * ⭐ 用户实测：「中间还要点对号，还要发送，这哪是直接对话啊？应该我一停顿，
 *   你就能直接回答才算是直接对话」⇒ 对话模式接 `onSpeechDone`；
 *   2026-12-26 真机再反馈「断句太差，没有拿到完整信息就发送了」⇒ 停顿只进入续说确认，
 *   期间重新开口取消，确认期满才 `voiceTurn.finish()`（时长 700/800ms 见 §32）。
 *   听写模式不传，行为不变。
 */
describe('G10 — 对话模式：停顿即说完自动发送（两段式确认）', () => {
  test('ceo-chat：仅对话模式传 onSpeechDone 与 700ms 停顿 + 800ms 确认窗口', () => {
    expect(ceoChatView).toMatch(/\.\.\.\(voiceMode === 'dialog'\s*\?/);
    expect(ceoChatView).toMatch(/segmentSilenceMs: VOICE_DIALOG_SILENCE_MS/);
    expect(ceoChatView).toMatch(/turnEndConfirmMs: VOICE_DIALOG_CONFIRM_MS/);
    expect(ceoChatView).toMatch(/onSpeechDone: \(\) => autoFinishRef\.current\(\)/);
    expect(ceoChatView).toMatch(/autoFinishRef\.current = voiceTurn\.finish;/);
    const entry = readStripped('stage/components/VoiceMicEntry.tsx');
    expect(entry).toMatch(/VOICE_DIALOG_SILENCE_MS,\s*VOICE_DIALOG_CONFIRM_MS/);
    const detector = readStripped('services/voice/turn-end-detector.ts');
    expect(detector).toMatch(/VOICE_DIALOG_SILENCE_MS = 700/);
    expect(detector).toMatch(/VOICE_DIALOG_CONFIRM_MS = 800/);
  });

  test('useSTT：本地 VAD 与 Web Speech 两条路径都接两段式确认', () => {
    expect(useSTT).toMatch(/if \(optionsRef\.current\.onSpeechDone\) \{\s*turnEnd\.onPause\(\);\s*return;/);
    expect(useSTT).toMatch(/turnEnd\.onSpeechStart\(\)/);
    expect(useSTT).toMatch(/if \(interim\) turnEnd\.onSpeechActivity\(\);\s*else turnEnd\.onFinalText\(\);/);
  });

  test('⭐ §33 对话模式自动发送后文字不得再落进输入框（commitOnEnd 只在听写模式为 true）', () => {
    expect(ceoChatView).toMatch(/commitOnEnd:\s*voiceMode !== 'dialog'/);
    // 守卫的接线：
    const draft = readStripped('hooks/useVoiceDraft.ts');
    expect(draft).toMatch(/if \(!commitOnEndRef\.current\) return;/);
    expect(ceoChatView).toMatch(/const voiceDraft = useVoiceDraft\(\{/);
  });
});

/**
 * G9b —— 全双工「需要办事 ⇒ 转交 CEO」（plan 197 §32，用户 2026-12-26 拍板）。
 *
 * 钉住接线：回复说完 ⇒ 判定 ⇒ 挂起全双工（不释放模型进程）⇒ 发转交消息 ⇒ 进入语音语境。
 * M1 去掉判定 ⇒ 红；M2 把 `suspend` 换回 `stop`（转交一次就卸载模型，回到全双工要重新加载）⇒ 红；
 * M3 去掉 `armForReply`（CEO 的回复不会被播报）⇒ 红。
 */
describe('G9b — 全双工转交 CEO', () => {
  test('ceo-chat：回复说完后判定并转交，随后进入语音语境', () => {
    expect(ceoChatView).toMatch(/if \(!needsCeoHandoff\(omniReply\.text\)\) return;/);
    expect(ceoChatView).toMatch(/omniSuspend\('[^']*'\);\s*void send\(buildCeoHandoffMessage\(omniReply\.text\)\);\s*void voiceTurn\.armForReply\(\);/);
  });

  test('useOmniDuplex：挂起只断开会话与麦克风，不停原生子进程', () => {
    const hook = readStripped('hooks/useOmniDuplex.ts');
    const suspendAt = hook.indexOf('const suspend = useCallback');
    const startAt = hook.indexOf('const start = useCallback');
    const suspendBody = hook.slice(suspendAt, startAt);
    expect(suspendBody).toMatch(/sessionRef\.current\?\.stop\(\)/);
    expect(suspendBody).not.toMatch(/omni_voice_stop/);
    expect(hook).toMatch(/setReply\(\{ text, seq: \+\+replySeqRef\.current, userTextForwarded: forwarded \}\)/);
  });

  test('G9c ⭐ 全双工用户原话进当前会话：识别文本 → send；已转发则不再发转交消息', () => {
    expect(ceoChatView).toMatch(/onUserText: \(text\) => \{\s*void send\(text\);/);
    expect(ceoChatView).toMatch(/transcribeUserAudio: canTranscribeUtterance\(sttOptions\.provider\)/);
    expect(ceoChatView).toMatch(/if \(omniReply\.userTextForwarded\) \{/);
    const hook = readStripped('hooks/useOmniDuplex.ts');
    expect(hook).toMatch(/encodeWavPcm16\(pcm\)/);
    expect(hook).toMatch(/onUserTextRef\.current\?\.\(text\)/);
    expect(hook).toMatch(/userSegmenterRef\.current\?\.push\(chunk\)/);
  });

  test('useVoiceTurn：armForReply 先进入语音语境再开麦', () => {
    expect(voiceTurn).toMatch(/const armForReply = useCallback\(async \(\) => \{\s*armedRef\.current = true;/);
  });
});

/**
 * G11 —— 端侧 MiniCPM-o 4.5 全双工语音（plan 197 A 线，2026-12-25 用户授权放宽大脑唯一）。
 *
 * 钉住三条不变量：
 * 1. `session.init` 绝不传 `system_prompt`（服务端复用 octx 时会污染后续所有会话）；
 * 2. 播报中开口打断走停播 + 保持同一 WS（不关麦、不重连）；
 * 3. CEO 页全双工不可用时回落 `voiceTurn.start()`，文字会话 / 听写零改动。
 */
describe('G11 — 端侧全双工接线与回落', () => {
  test('omniDuplex：session.init 不传 system_prompt，且播报中 VAD 触发 interrupt', () => {
    const duplex = readStripped('services/voice/omniDuplex.ts');
    const protocol = readStripped('services/voice/omniProtocol.ts');
    expect(protocol).toMatch(/mode: 'full_duplex', use_tts: true/);
    expect(duplex).not.toMatch(/system_prompt\s*:/);
    expect(protocol).not.toMatch(/local[\s\S]{0,120}system_prompt\s*:/);
    expect(duplex).toMatch(/if \(state === 'speaking'\)/);
    expect(duplex).toMatch(/aboveThresholdMs >= OMNI_BARGE_IN_HOLD_MS/);
    expect(duplex).toMatch(/void interrupt\(\)/);
    expect(duplex).toMatch(/mutedResponseId = activeResponseId;/);
  });

  test('ceo-chat：全双工仅对话模式启用，启动失败回落既有半双工', () => {
    expect(ceoChatView).toMatch(/useOmniDuplex\(\{\s*enabled: voiceMode === 'dialog',/);
    expect(ceoChatView).toMatch(/void omniStart\(\)\.then\(\(started\) => \{\s*if \(!started\) void voiceTurn\.start\(\);/);
    expect(ceoChatView).toMatch(/omniActive=\{omni\.active\}/);
    expect(ceoChatView).toMatch(/onOmniStop=\{omni\.stop\}/);
  });

  test('useOmniDuplex：Tauri 原生形态探测 + 停播时停子进程', () => {
    const hook = readStripped('hooks/useOmniDuplex.ts');
    expect(hook).toMatch(/invoke<OmniVoiceProbe>\('omni_voice_probe'\)/);
    expect(hook).toMatch(/invoke<OmniVoiceProbe>\('omni_voice_start'\)/);
    expect(hook).toMatch(/invoke\('omni_voice_stop'\)/);
    expect(hook).toMatch(/if \(!isTauriMode\(\)\)/);
  });

  // 用户 2026-12-26 截图批注：输入框上方的成功态状态行**不露模型名**
  // （「端侧 MiniCPM-o 4.5 全双工 · 可直接开口打断」⇒「端侧语音开启，可直接开口打断」）。
  // 云端通道那条是另一条文案，不得被顺手写成「端侧」。
  test('useOmniDuplex：端侧成功态状态行不露模型名；云端通道文案不写成「端侧」', () => {
    const hook = readStripped('hooks/useOmniDuplex.ts');
    expect(hook).toContain("setNotice('端侧语音开启，可直接开口打断')");
    const localSuccess = hook.slice(
      hook.indexOf("invoke<OmniVoiceProbe>('omni_voice_start')"),
      hook.indexOf('return true;', hook.indexOf("invoke<OmniVoiceProbe>('omni_voice_start')")),
    );
    expect(localSuccess).not.toMatch(/MiniCPM-o|全双工 ·/);
    // 云端通道的文案是另一条（云端确为 MiniCPM-o 4.5 实时 API），只钉住「不写成端侧」。
    const cloudBranch = hook.slice(hook.indexOf("if (channel === 'cloud') {"));
    const cloudNotice = cloudBranch.match(/setNotice\('([^']+)'\);/)?.[1];
    expect(cloudNotice).toMatch(/^云端/);
    expect(cloudNotice).not.toMatch(/端侧/);
  });

  // plan 197 §26（2026-12-25 真机复现）：WebKit 的 getUserMedia 必须由用户手势直接
  // 驱动 —— 若先 await IPC 再开麦，手势失效 ⇒ SecurityError: The operation is insecure。
  test('useOmniDuplex：预开麦必须在 await IPC 启动引擎之前（手势内 getUserMedia）', () => {
    const hook = readStripped('hooks/useOmniDuplex.ts');
    const micStart = hook.indexOf('await pendingMic.start()');
    const engineStart = hook.indexOf("invoke<OmniVoiceProbe>('omni_voice_start')");
    expect(micStart).toBeGreaterThan(-1);
    expect(engineStart).toBeGreaterThan(micStart);
    // SecurityError 给可操作指引，不透传裸英文；未就绪时不开麦直接回落。
    expect(hook).toMatch(/describeOmniStartError/);
    expect(hook).toMatch(/availability !== 'ready'/);
    // §27：麦克风 / WS 两处 SecurityError 分阶段打标签，避免误报 TCC。
    const mic = readStripped('services/voice/omniAudio.ts');
    const duplex = readStripped('services/voice/omniDuplex.ts');
    expect(mic).toMatch(/\[omni-mic\]/);
    expect(duplex).toMatch(/\[omni-ws\]/);
  });
});

/**
 * G12 —— 一键下载 + 硬件门禁 + 语音页跳转「语音识别」设置（plan 197 §18.2.2 ①③④ / §25）。
 */
describe('G12 — 端侧语音一键安装与跳转', () => {
  test('ceo-chat：未安装时提供「去语音识别下载」跳转', () => {
    expect(ceoChatView).toMatch(/omni\.needInstall/);
    expect(ceoChatView).toMatch(/onClick=\{omni\.openVoiceSettings\}/);
    expect(ceoChatView).toMatch(/data-testid="voice-omni-open-models"/);
  });

  test('useOmniDuplex：探测硬件门禁与安装状态并走统一导航', () => {
    const hook = readStripped('hooks/useOmniDuplex.ts');
    expect(hook).toMatch(/evaluateOmniGateFromProbe\(probe\.hardware\)/);
    expect(hook).toMatch(/setNeedInstall\(!probe\.installed\)/);
    expect(hook).toMatch(/navigateToSettings\('voice'\)/);
  });

  test('VoiceTab 接入一键安装卡片，卡片含进度事件 / 下载 / 取消', () => {
    const tab = readStripped('components/SettingsPanel/VoiceTab.tsx');
    const modelTab = readStripped('components/SettingsPanel/ModelTab.tsx');
    const section = readStripped('components/SettingsPanel/OmniVoiceInstallSection.tsx');
    expect(tab).toMatch(/<OmniVoiceInstallSection \/>/);
    expect(modelTab).not.toMatch(/<OmniVoiceInstallSection \/>/);
    expect(section).toMatch(/omni_download_start/);
    expect(section).toMatch(/omni_download_cancel/);
    expect(section).toMatch(/omni-download:\/\/progress/);
    expect(section).toMatch(/gate\?\.allowed && !installed/);
  });
});

/**
 * G13 —— 官方实时 API 备选通道（plan 197 §23；默认仍走本机，可显式切换）。
 */
describe('G13 — 云端备选通道默认关闭且可切换', () => {
  test('云端默认关闭，Key 存本机配置文件，不进前端仓库', () => {
    const hook = readStripped('hooks/useOmniDuplex.ts');
    expect(hook).toMatch(/const channel: OmniChannel = cloudConfig\.enabled && cloudConfig\.apiKey \? 'cloud' : 'local'/);
    expect(hook).toMatch(/omni_cloud_config_get/);
    const section = readStripped('components/SettingsPanel/OmniVoiceInstallSection.tsx');
    expect(section).toMatch(/omni_cloud_config_set/);
    expect(section).toMatch(/语音将发往 ModelBest 官方实时/);
    // ⭐ plan 197 §25 —— 用户批注「没有网址，去哪里申请 apikey?」
    expect(section).toMatch(/https:\/\/platform\.modelbest\.cn\//);
    expect(section).toMatch(/前往 ModelBest 开放平台获取 API Key/);
  });

  test('两通道共用同一套事件归一化与音频面', () => {
    const protocol = readStripped('services/voice/omniProtocol.ts');
    expect(protocol).toMatch(/normalizeOmniEvent/);
    expect(protocol).toMatch(/session\.queue_done/);
    expect(protocol).toMatch(/response\.output_audio\.delta/);
    expect(protocol).toMatch(/api\.modelbest\.cn\/v1\/realtime/);
  });
});

/**
 * G14 —— 「＋更多 › 电脑操控」开关全链路（plan 197 §24）。
 *
 * 判据分三层：① UI 开关存在；② 两个宿主都接本轮 prefs；
 * ③ sidecar 默认剥离 computer_use_*，且写操作仍过审批门。
 */
describe('G14 — 电脑操控开关全链路', () => {
  test('菜单 + Actions 暴露电脑操控开关（默认关）', () => {
    const menu = readStripped('components/common/ChatInputMoreMenu.tsx');
    const actions = readStripped('components/common/ChatInputActions.tsx');
    expect(menu).toMatch(/data-testid="chat-input-more-computer"/);
    expect(menu).toMatch(/computerOn = false/);
    expect(actions).toMatch(/computerOn=\{computerOn\}/);
    expect(actions).toMatch(/onToggleComputer=\{onToggleComputer\}/);
  });

  test('老板页与员工会话页都接了 allowComputerUse 与权限探测', () => {
    const ceo = readStripped('stage/components/ceo-chat.tsx');
    const session = readStripped('components/SessionPanel/index.tsx');
    for (const src of [ceo, session]) {
      expect(src).toMatch(/allowComputerUse = activeSession\?\.allowComputerUse \?\? false/);
      expect(src).toMatch(/probeComputerUseCapabilities\(\)/);
      expect(src).toMatch(/computerOn=\{allowComputerUse\}/);
    }
    expect(ceo).toMatch(/allowComputerUse,\n\s+\},/);
    expect(session).toMatch(/allowComputerUse: effectiveSession\?\.allowComputerUse \?\? false/);
  });

  test('sidecar 按轮门控 computer_use_*，默认剥离；审批门保留', () => {
    const sidecar = stripComments(readFileSync(resolve(WEB_ROOT, '../clawdao/src/server/tool-gating.ts'), 'utf-8'));
    const gate = stripComments(readFileSync(resolve(WEB_ROOT, '../clawdao/src/server/extensions/approval-gate.ts'), 'utf-8'));
    const ext = stripComments(readFileSync(resolve(WEB_ROOT, '../clawdao/src/server/extensions/computer-use.ts'), 'utf-8'));
    expect(sidecar).toMatch(/if \(options\.allowComputerUse !== true\)/);
    expect(sidecar).toMatch(/!isComputerUseToolName\(n\)/);
    expect(gate).toMatch(/isComputerUseWriteTool\(toolName\)/);
    expect(ext).toMatch(/CLAWDAO_COMPUTER_USE === '0'/);
  });
});

/**
 * G15 —— 端侧语音引擎启动加速（plan 197 §34，2026-12-26 用户反馈「起来有点慢」）。
 *
 * 钉住三条不变量：
 * 1. **空闲保活**：页面卸载只断 WS + `omni_voice_release`（不杀进程，模型留在
 *    `shared_octx`），再进对话页 / 点 🎙 不必重加载 8.3 GB；显式停止（✕ / 出错）
 *    仍 `omni_voice_stop` 立即释放。
 * 2. **后台预热**：可用且走本机通道 ⇒ `omni_voice_prewarm`（幂等）提前把模型加载好。
 * 3. **预热先收尾再开 WS**：`start()` 在 `omni_voice_start` 之前 `await` 预热 Promise
 *    （最多 `OMNI_PREWARM_WAIT_MAX_MS`）—— 两条 `omni_init` 同时跑会各自持一份模型。
 */
describe('G15 — 端侧语音启动加速（空闲保活 + 后台预热）', () => {
  test('卸载走空闲释放而不是杀进程；显式 stop 仍然杀', () => {
    const hook = readStripped('hooks/useOmniDuplex.ts');
    // 卸载清理调的是 release()
    expect(hook).toMatch(/useEffect\(\(\) => \(\) => release\(\), \[release\]\)/);
    const releaseAt = hook.indexOf('const release = useCallback');
    const startAt = hook.indexOf('const start = useCallback');
    const releaseBody = hook.slice(releaseAt, startAt);
    expect(releaseBody).toMatch(/invoke\('omni_voice_release'\)/);
    expect(releaseBody).not.toMatch(/omni_voice_stop/);
    // 显式停止 = 立即杀进程（✕ / onError 回落）
    const stopAt = hook.indexOf('const stop = useCallback');
    const stopBody = hook.slice(stopAt, releaseAt);
    expect(stopBody).toMatch(/invoke\('omni_voice_stop'\)/);
    // 挂起（§32 转交 CEO）仍然既不杀也不 release（模型与 WS 都不动它）
    const suspendAt = hook.indexOf('const suspend = useCallback');
    const suspendBody = hook.slice(suspendAt, startAt);
    expect(suspendBody).not.toMatch(/omni_voice_release|omni_voice_stop/);
  });

  test('可用且走本机通道时后台预热，且幂等', () => {
    const hook = readStripped('hooks/useOmniDuplex.ts');
    const prewarmAt = hook.indexOf('const ensurePrewarmed = useCallback');
    const refreshAt = hook.indexOf('const refreshProbe = useCallback');
    const prewarmBody = hook.slice(prewarmAt, refreshAt);
    expect(prewarmBody).toMatch(/invoke\('omni_voice_prewarm'\)/);
    // 幂等：同一个 Promise 只发一次 IPC
    expect(prewarmBody).toMatch(/if \(!prewarmRef\.current\)/);
    // 只有「可用 + 本机通道」分支才预热（云端通道不加载本机 8.3 GB 模型）
    const probeAt = hook.indexOf('const refreshProbe = useCallback');
    const probeBody = hook.slice(probeAt, hook.indexOf('const stop = useCallback'));
    expect(probeBody).toMatch(/else if \(probe\.available\) \{\s*setAvailability\('ready'\);\s*setNotice\(null\);\s*void ensurePrewarmed\(\);/);
    // 云端通道分支内不得预热本机模型（8.3 GB 不该为云端通道常驻）
    const cloudAt = probeBody.indexOf("cloud.enabled && cloud.apiKey");
    const readyAt = probeBody.indexOf("else if (probe.available)");
    expect(probeBody.slice(cloudAt, readyAt)).not.toMatch(/ensurePrewarmed/);
  });

  test('start() 先等预热收尾再启动引擎（避免两条 omni_init 抢 shared_octx）', () => {
    const hook = readStripped('hooks/useOmniDuplex.ts');
    const raceAt = hook.indexOf('ensurePrewarmed(),');
    const engineStart = hook.indexOf("invoke<OmniVoiceProbe>('omni_voice_start')");
    const micStart = hook.indexOf('await pendingMic.start()');
    expect(raceAt).toBeGreaterThan(-1);
    expect(raceAt).toBeGreaterThan(micStart);
    expect(engineStart).toBeGreaterThan(raceAt);
    expect(hook).toMatch(/OMNI_PREWARM_WAIT_MAX_MS = 15000/);
  });

  test('新命令进原生白名单（web gateway + sidecar native-only）', () => {
    const gateway = readStripped('services/gatewayCommands.ts');
    const sidecar = stripComments(
      readFileSync(resolve(WEB_ROOT, '../clawdao/src/server/commands/native-only.ts'), 'utf-8'),
    );
    for (const cmd of ['omni_voice_release', 'omni_voice_prewarm']) {
      expect(gateway).toContain(cmd);
      expect(sidecar).toContain(cmd);
    }
  });
});
