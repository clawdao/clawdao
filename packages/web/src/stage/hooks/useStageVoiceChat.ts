// file-length-exempt: useStageVoiceChat.ts: 848 行（mic + VAD + STT + TTS + 唤醒词 + 视觉驱动）；v1.0.5 唤醒词 + v1.0.4 共享代码抽取后处理；v1.0.37/plan 152 删掉「语音入口自动发送 + LLM + TTS」整段（975 → 848 行）

import { useState, useCallback, useEffect, useRef } from 'react';
import { listen, type UnlistenFn } from '@/services/tauri';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import { useSTT } from '../../hooks/useSTT';
import { useTTS } from '../../hooks/useTTS';
import { useWakeWord } from '../../hooks/useWakeWord';
import { useResolvedVoiceConfig } from '../../hooks/useResolvedVoiceConfig';
import {
  transitionState,
  updateTurn,
  resetTurn,
} from '../../store/slices/turn.slice';
import {
  subtitleUpdated,
  spotlightSet,
  recordingStart,
  recordingStop,
} from '../../store/slices/stage.slice';
import { selectIsLive } from '../../store/slices/stage.slice';
import { addUserMessage, addCeoMessage } from '../../store/slices/ceoChat.slice';
import { selectActiveCeoSessionId } from '../../store/slices/ceoChat.slice';
import { selectAllEmployees } from '../../store/slices/employee.slice';
import { getCeoEmployee, runMemoryFallback } from '../services/ceo-chat-service';
import { classifyIntent } from '../services/intent-classifier';
import type { HandlerContext } from '../services/intent-classifier';
import { LiveChatAdapter } from '../services/live-chat-adapter';
import { isVoiceStopCommand } from '../../services/voiceCommands';
import { invoke } from '../../services/tauri';
import { safeUnlistenAll } from '../../services/tauriUnlisten';
import { useVoiceSession } from '../../hooks/useVoiceSession';
// ⭐ v1.0.37 / plan 152 —— 语音识别结果的**唯一去处**：CEO 页输入框（草稿）。
//   发送权回到用户手里（用户 2026-11-26：「我没让你自动提交」）。
import { appendChatDraft } from '../../hooks/useChatDraft';
import type { TurnState } from '@clawdao/shared-types';

const CEO_ID = 'ceo-director';

/**
 * Orchestration hook tying voice input → LLM → TTS → TurnFSM.
 *
 * Manages the complete voice interaction lifecycle:
 * IDLE → LISTENING → TRANSCRIBING → PROCESSING → SPEAKING → IDLE
 */
export function useStageVoiceChat() {
  const dispatch = useAppDispatch();
  const employees = useAppSelector(selectAllEmployees);

  // Derive CEO name from live employee data (never hardcoded)
  const ceoEmployee = getCeoEmployee(employees);
  const ceoName = ceoEmployee?.name || 'CEO';

  const modelState = useAppSelector((s) => s.model);
  const modelEntries = modelState.entries;
  const aigcInstances = useAppSelector((s) => s.aigc.instances);
  const aigcPackages = useAppSelector((s) => s.aigc.packages);

  // Voice settings from settingsSlice
  const voiceSettings = useAppSelector((s) => s.settings.settings?.voice);
  const isLive = useAppSelector(selectIsLive);
  // ⭐ v1.0.37 / plan 152 —— 语音识别结果要写进 CEO 页输入框 ⇒ 必须知道
  //   当前是哪个 CEO 会话（与 ceo-chat.tsx 读的是同一个选择器）。
  const activeCeoSessionId = useAppSelector(selectActiveCeoSessionId);

  // Voice target: null = CEO, otherwise employee ID
  const [voiceTarget, setVoiceTarget] = useState<string | null>(null);
  const [takeoverTarget, setTakeoverTarget] = useState<string | null>(null);

  // Derive current target employee. CEO_ID is synthetic ('ceo-director'), so resolve
  // it to the actual CEO employee from the database to read per-employee voice config.
  const targetEmployeeId = takeoverTarget || voiceTarget || CEO_ID;
  const targetEmployee = targetEmployeeId !== CEO_ID
    ? employees.find((e) => e.id === targetEmployeeId)
    : ceoEmployee;

  // Shared voice config resolver (used by both Stage and Overlay)
  const {
    sttOptions,
    ttsOptions,
    stopCommands: stageStopCommands,
    wakeWord: wakeWordText,
    enableWakeWord,
  } = useResolvedVoiceConfig(
    targetEmployee,
    voiceSettings as Record<string, unknown> | undefined,
    aigcInstances,
    modelEntries,
    aigcPackages,
  );

  // Ref so callbacks can read current options without stale closures
  const sttOptionsRef = useRef(sttOptions);
  sttOptionsRef.current = sttOptions;

  const stt = useSTT(sttOptions);
  const tts = useTTS(ttsOptions);

  // Track whether we're in an active voice session
  const [isVoiceActive, setIsVoiceActive] = useState(false);
  const sessionRef = useRef(false);
  const transcriptProcessedRef = useRef(false);
  // Capture the last transcript value before stopListening clears recognition
  const lastTranscriptRef = useRef('');

  // Voice session state (cross-window lifecycle)
  const voiceSession = useVoiceSession();
  const isHijacked = voiceSession.sessionState === 'active' && voiceSession.sessionSource === 'overlay';
  // Idle timeout ref for sleeping transition
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ─── Live Chat Adapter ───
  const chatAdapterRef = useRef<LiveChatAdapter | null>(null);

  // ─── Wake Word ───
  const wakeWordListeningRef = useRef(false);
  // Cooldown after wake word trigger — prevents echo/re-trigger from TTS residual audio
  const wakeWordCooldownUntilRef = useRef(0);

  const wakeWord = useWakeWord({
    autoStart: false,
    autoResume: false, // Stage manages wake word recovery timing manually
    onWakeWord: async (event) => {
      console.log('[Stage] ⭐ Wake word detected:', event.keywordId, 'confidence:', event.confidence);
      // Stop wake word to prevent duplicate triggers, then start voice input
      await wakeWord.stopListening();
      wakeWordListeningRef.current = false;
      // Set cooldown to prevent immediate re-trigger from residual audio or echo
      wakeWordCooldownUntilRef.current = Date.now() + 3000;
      // Small delay to let the mic settle before starting STT
      await new Promise((r) => setTimeout(r, 100));
      await startVoiceInputRef.current();
    },
  });

  // Sync wake word text to Rust backend whenever it changes
  useEffect(() => {
    const text = wakeWordText || '';
    invoke('voice_set_wake_word_text', { text }).catch((e: any) => {
      console.error('[Stage] Failed to set wake word text:', e);
    });
  }, [wakeWordText]);

  // ⭐ v1.0.37 / plan 152 —— **TTS 尾音冷却闸门**。
  //
  // 旧实现里「TTS 结束后延迟恢复唤醒词」这段逻辑挂在「语音 → LLM → TTS」链路的
  // 末尾；plan 152 把语音入口改成「只听写、不自动发送」后那段链路没了
  // ⇒ 恢复逻辑必须自己活着。
  //
  // 为什么用「闸门时刻」而不是「一个 setTimeout 去启动」：
  //   唤醒词的**启动权**必须仍然归下面的生命周期 effect（它才持有
  //   「overlay 互斥 / 用户开关 / session 状态」这几道闸）；
  //   这里只负责回答「现在允不允许启动」。
  //
  // ⭐ 用 **state** 而不是 ref：冷却结束时必须让生命周期 effect **重新跑一次**
  //   （ref 变了不会触发 effect）⇒ 否则 TTS 一播完唤醒词就永远不再待命。
  const [wakeWordGate, setWakeWordGate] = useState(0);
  useEffect(() => {
    if (!tts.isSpeaking) return;
    // TTS 开始 ⇒ 立刻把闸门推到 3 秒后（尾音散掉之前不许唤醒）。
    const readyAt = Date.now() + 3000;
    setWakeWordGate(readyAt);
    const timer = setTimeout(() => setWakeWordGate(0), Math.max(0, readyAt - Date.now()));
    return () => clearTimeout(timer);
  }, [tts.isSpeaking]);

  // Wake word lifecycle: start/stop based on voice session state, overlay mutex, and user preference
  useEffect(() => {
    // Wake word disabled by user — stop if running and do not restart
    if (!enableWakeWord) {
      if (wakeWordListeningRef.current) {
        console.log('[Stage] Wake word stopping — disabled in settings');
        wakeWord.stopListening();
        wakeWordListeningRef.current = false;
      }
      return;
    }

    // Overlay is using voice or shown — Stage wake word must not compete for mic
    if (isHijacked || isOverlayActiveRef.current) {
      if (wakeWordListeningRef.current) {
        console.log('[Stage] Wake word stopping — overlay is active or shown');
        wakeWord.stopListening();
        wakeWordListeningRef.current = false;
      }
      return;
    }

    const canListen =
      (voiceSession.sessionState === 'inactive' || voiceSession.sessionState === 'sleeping') &&
      (voiceSession.sessionSource === 'stage' || voiceSession.sessionSource === null) &&
      // ⭐ v1.0.37 / plan 152 —— TTS 播放中**不**启动唤醒词：
      //   否则 CEO 自己的声音会把麦克风重新打开（用户报「后台一直有一个声音在执行」）。
      !tts.isSpeaking &&
      // ⭐ 并且要等「TTS 尾音冷却」结束（见下面的 wakeWordGate effect）。
      Date.now() >= wakeWordGate;
    const cooldownExpired = Date.now() > wakeWordCooldownUntilRef.current;

    if (canListen && !wakeWordListeningRef.current && cooldownExpired) {
      console.log('[Stage] Wake word starting — session state:', voiceSession.sessionState);
      wakeWordListeningRef.current = true;
      if (voiceSession.sessionState === 'inactive') {
        // Transition to SLEEPING first so Rust will emit wake events
        voiceSession.setState('sleeping', 'stage').then(() => {
          if (wakeWordListeningRef.current) {
            wakeWord.startListening().catch((e: any) => {
              console.error('[Stage] Failed to start wake word:', e);
              wakeWordListeningRef.current = false;
            });
          }
        }).catch((e: any) => {
          console.error('[Stage] Failed to set sleeping state:', e);
          wakeWordListeningRef.current = false;
        });
      } else {
        // Already sleeping — start listening directly
        wakeWord.startListening().catch((e: any) => {
          console.error('[Stage] Failed to start wake word:', e);
          wakeWordListeningRef.current = false;
        });
      }
    } else if (!canListen && wakeWordListeningRef.current) {
      console.log('[Stage] Wake word stopping — session no longer idle/sleeping');
      wakeWord.stopListening();
      wakeWordListeningRef.current = false;
    }
  }, [
    voiceSession.sessionState,
    voiceSession.sessionSource,
    isHijacked,
    enableWakeWord,
    tts.isSpeaking,
    wakeWordGate,
  ]);

  // --- Turn FSM helpers ---
  const doTransition = useCallback(
    (employeeId: string, from: TurnState, to: TurnState) => {
      dispatch(transitionState({ employeeId, from, to }));
    },
    [dispatch]
  );

  const ensureTurn = useCallback(
    (employeeId: string, source: 'voice' | 'text' = 'voice') => {
      dispatch(
        updateTurn({
          employeeId,
          state: 'IDLE',
          turnId: `turn-${Date.now()}`,
          source,
          attempts: 0,
          updatedAt: new Date().toISOString(),
        })
      );
    },
    [dispatch]
  );

  // --- Start/stop voice input ---
  const startVoiceInput = useCallback(
    async (employeeId?: string) => {
      // Skip if overlay is using voice (exclusive engine mode)
      if (isHijacked) {
        console.log('[useStageVoiceChat] startVoiceInput skipped — overlay is active');
        return;
      }
      // Skip if already in an active voice session
      // Defensive: if state is 'active' but source is not 'stage', it's stale — reset and continue
      if (voiceSession.sessionState === 'active') {
        if (voiceSession.sessionSource !== 'stage') {
          console.log('[useStageVoiceChat] Stale active state from', voiceSession.sessionSource, '— resetting');
          await voiceSession.setState('inactive', 'stage');
        } else {
          console.log('[useStageVoiceChat] startVoiceInput skipped — already active');
          return;
        }
      }
      const targetId = employeeId || voiceTarget || CEO_ID;
      ensureTurn(targetId, 'voice');
      doTransition(targetId, 'IDLE', 'LISTENING');

      setIsVoiceActive(true);
      sessionRef.current = true;
      transcriptProcessedRef.current = false;
      lastTranscriptRef.current = '';
      dispatch(recordingStart());

      // Update session to active
      voiceSession.setState('active', 'stage');

      try {
        console.log('[useStageVoiceChat] startVoiceInput, provider:', sttOptionsRef.current.provider, 'target:', targetId);
        await stt.startListening();
      } catch (err: any) {
        setIsVoiceActive(false);
        sessionRef.current = false;
        voiceSession.setState('inactive', 'stage');
        dispatch(recordingStop());
        doTransition(targetId, 'LISTENING', 'ERROR');
        dispatch(
          subtitleUpdated({
            id: `err-${Date.now()}`,
            employeeId: targetId,
            employeeName: ceoName,
            text: `麦克风启动失败: ${err?.message || '未知错误'}`,
            timestamp: Date.now(),
          })
        );
      }
    },
    [voiceTarget, ensureTurn, doTransition, stt, dispatch, ceoName, voiceSession, isHijacked]
  );

  // Keep ref updated so wake word callback always calls the latest version
  const startVoiceInputRef = useRef(startVoiceInput);
  startVoiceInputRef.current = startVoiceInput;

  const stopVoiceInput = useCallback(() => {
    // Skip if overlay is using voice (exclusive engine mode)
    if (isHijacked) return;
    // Capture the latest transcript/interim from stt before the recognition stops,
    // so we don't lose the final result if stopListening clears things.
    lastTranscriptRef.current = stt.transcript || stt.interimTranscript || '';
    console.log('[useStageVoiceChat] stopVoiceInput, captured transcript:', lastTranscriptRef.current.slice(0, 40));

    // Clear session immediately so the transcript effect won't auto-relisten
    // after processing the final transcript. The effect still runs because it
    // doesn't gate on sessionRef — only the auto-relisten at its tail does.
    sessionRef.current = false;
    stt.stopListening();
    setIsVoiceActive(false);
    dispatch(recordingStop());
    if (targetEmployeeId) {
      doTransition(targetEmployeeId, 'LISTENING', 'IDLE');
    }
    // Mark session as sleeping so wake word can resume listening
    voiceSession.setState('sleeping', 'stage');
  }, [stt, dispatch, targetEmployeeId, doTransition, voiceSession, isHijacked]);

  // Log and surface STT errors (e.g. missing apiKey/baseUrl, local service down)
  useEffect(() => {
    if (stt.error) {
      console.error('[useStageVoiceChat] STT error:', stt.error);
      // Surface actionable errors in the conversation UI so users know what to fix
      const isLocalServiceError = /本地 FunASR 服务未启动/.test(stt.error);
      const isApiKeyError = /api key|apikey|api_key/i.test(stt.error);
      if (isLocalServiceError || isApiKeyError) {
        dispatch(
          subtitleUpdated({
            id: `stt-err-${Date.now()}`,
            employeeId: targetEmployeeId || CEO_ID,
            employeeName: ceoName,
            text: stt.error,
            timestamp: Date.now(),
          })
        );
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stt.error]);

  // --- Process STT transcript changes ---
  //
  // ⭐⭐ v1.0.37 / plan 152 —— **语音不再自动发送**。
  //
  // 用户 2026-11-26 原话：「语音一停止就自动提交发送」「我没让你自动提交」。
  // 旧行为：只要「不聆听且不处理中」就把 transcript `dispatch(addUserMessage(...))`
  //   ⇒ 用户按「停止」等于用户按「发送」，一个字都改不了。
  //
  // ⇒ 现在：识别结果写进 **CEO 页输入框（草稿）**，由用户自己点发送。
  //   这与 CEO 页麦克风的行为（`useVoiceDraft`）是**同一条机制**（coding-standards §10）。
  useEffect(() => {
    // Skip when overlay is using voice (exclusive engine mode)
    if (isHijacked) return;

    // Clear idle timeout — user has just spoken
    if (idleTimerRef.current) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }

    const text = stt.transcript?.trim();
    const interimText = stt.interimTranscript?.trim();
    // Fallback chain: final transcript → interim → capture from stopVoiceInput → empty
    const effectiveText = text || interimText || lastTranscriptRef.current || '';
    console.log('[useStageVoiceChat] transcript effect:', {
      transcript: effectiveText.slice(0, 30),
      isListening: stt.isListening,
      isProcessing: stt.isProcessing,
      processed: transcriptProcessedRef.current,
      hasInterimFallback: !text && !!interimText,
    });

    if (
      !effectiveText ||
      stt.isListening ||
      stt.isProcessing ||
      transcriptProcessedRef.current
    ) {
      return;
    }

    // Voice stop command detection (supports custom commands from employee config)
    if (isVoiceStopCommand(effectiveText, stageStopCommands)) {
      console.log('[useStageVoiceChat] Stop command detected:', effectiveText);
      stopVoiceInput();
      tts.stop();
      dispatch(
        subtitleUpdated({
          id: `cmd-${Date.now()}`,
          employeeId: targetEmployeeId,
          employeeName: ceoName,
          text: '语音已关闭',
          timestamp: Date.now(),
        })
      );
      stt.clearTranscript();
      transcriptProcessedRef.current = false;
      lastTranscriptRef.current = '';
      return;
    }

    transcriptProcessedRef.current = true;

    const currentTarget = takeoverTarget || voiceTarget || CEO_ID;
    const isCeo = currentTarget === CEO_ID;

    // 字幕：让舞台显示「听到了什么」（不发送，只回显）。
    dispatch(
      subtitleUpdated({
        id: `sub-${Date.now()}`,
        employeeId: currentTarget,
        employeeName: isCeo ? ceoName : currentTarget,
        text: effectiveText,
        timestamp: Date.now(),
      })
    );

    if (isCeo) {
      // ⭐ 写进 CEO 输入框（草稿）—— **不发送**。
      //   写盘失败（隐私模式 / 配额满）⇒ 回显到字幕，用户至少能看到文字。
      if (!appendChatDraft(activeCeoSessionId, effectiveText)) {
        console.warn('[useStageVoiceChat] Failed to append voice text to CEO draft');
      }
    } else {
      // 非 CEO 目标：没有对应的输入框 ⇒ 只回显字幕（用户可自行复制）。
      dispatch(
        subtitleUpdated({
          id: `sub-direct-${Date.now()}`,
          employeeId: currentTarget,
          employeeName: currentTarget,
          text: `[直接指令] ${effectiveText}`,
          timestamp: Date.now(),
        })
      );
    }

    // ── 收尾：这一轮结束，但**没有**发出去 ──
    stt.clearTranscript();
    transcriptProcessedRef.current = false;
    lastTranscriptRef.current = '';
    // ⭐ `LISTENING → IDLE` 是回合状态机里**合法**的那条边
    //   （`TURN_TRANSITIONS.IDLE = ['LISTENING']` ⇒ `IDLE → IDLE` 反而非法，
    //    会被 reducer 拒绝 ⇒ turn 永远停在「聆听中」）。
    doTransition(currentTarget, 'LISTENING', 'IDLE');
    sessionRef.current = false;
    setIsVoiceActive(false);
    dispatch(recordingStop());
    // 回到 sleeping ⇒ 唤醒词（若启用）可以重新待命。
    voiceSession.setState('sleeping', 'stage');
    console.log('[useStageVoiceChat] Voice captured — text placed in the chat input (not sent)');
  }, [
    stt.transcript,
    stt.isListening,
    stt.isProcessing,
    stt.interimTranscript,
    isHijacked,
    activeCeoSessionId,
  ]);

  // Interruption: handled by auto-relisten logic.
  // When user clicks mic while TTS is speaking, the existing session stops
  // and a new LISTENING turn begins.

  // --- Send text input (alternative to voice) ---
  const sendTextInput = useCallback(
    async (text: string, employeeId?: string) => {
      if (!text.trim()) return;

      const targetId = employeeId || voiceTarget || CEO_ID;
      const isCeo = targetId === CEO_ID;

      ensureTurn(targetId, 'text');
      doTransition(targetId, 'IDLE', 'PROCESSING');

      if (isCeo) {
        dispatch(addUserMessage(text));

        try {
          // ── Memory-write fallback (text-input variant) ─────────────
          const memFallback = await runMemoryFallback({
            text,
            employees,
            modelState,
            channel: 'voice-text',
            onWritten: (intent, id) => {
              const summary = `✅ 已记录到系统长期记忆（${intent.type}）：\n\n${intent.content}\n\n— id: ${id}`;
              dispatch(addCeoMessage(summary));
            },
          });
          if (memFallback.handled) {
            doTransition(targetId, 'PROCESSING', 'IDLE');
            return;
          }

          const context: HandlerContext = {
            text,
            employees,
            messages: [],
            ceo: ceoEmployee ?? null,
            modelState,
          };

          const result = await classifyIntent(text, context);

          const reply = result.reply || '';

          if (result.command) {
            dispatch(spotlightSet(result.command.employeeId));
            setVoiceTarget(result.command.employeeId);
          }

          // ⭐⭐ v1.0.33 / fix-39 —— 语音入口同样**不再**从 LLM 输出造 taskQueue 条目。
          //   CEO 派工的唯一机制是 sidecar 原生 `dispatch_to_employee`（与文字入口同一条）。
          dispatch(addCeoMessage(reply));

          dispatch(
            subtitleUpdated({
              id: `sub-${Date.now()}`,
              employeeId: targetId,
              employeeName: ceoName,
              text: reply,
              timestamp: Date.now(),
            })
          );

          // Speak if voice is active
          if (isVoiceActive) {
            doTransition(targetId, 'PROCESSING', 'SPEAKING');
            try {
              await tts.speak(reply);
            } catch {
              // Non-fatal
            }
          }
          doTransition(targetId, isVoiceActive ? 'SPEAKING' : 'PROCESSING', 'IDLE');
        } catch (err: any) {
          doTransition(targetId, 'PROCESSING', 'ERROR');
          dispatch(
            subtitleUpdated({
              id: `err-${Date.now()}`,
              employeeId: targetId,
              employeeName: ceoName,
              text: `处理失败: ${err?.message || '未知错误'}`,
              timestamp: Date.now(),
            })
          );
        }
      } else {
        // Direct employee text
        dispatch(
          subtitleUpdated({
            id: `sub-${Date.now()}`,
            employeeId: targetId,
            employeeName: targetId,
            text: `[指令] ${text}`,
            timestamp: Date.now(),
          })
        );
        doTransition(targetId, 'PROCESSING', 'IDLE');
      }
    },
    [
      voiceTarget,
      employees,
      modelState,
      isVoiceActive,
      ensureTurn,
      doTransition,
      dispatch,
      tts,
      ceoName,
    ]
  );

  // --- Takeover ---
  const takeover = useCallback(
    (employeeId: string) => {
      tts.stop();
      stt.stopListening();
      setTakeoverTarget(employeeId);
      setIsVoiceActive(false);
      sessionRef.current = false;
      dispatch(recordingStop());
    },
    [tts, stt, dispatch]
  );

  const releaseTakeover = useCallback(() => {
    setTakeoverTarget(null);
  }, []);

  // --- Overlay mutex: pause Stage voice when Overlay is shown ---
  const isOverlayActiveRef = useRef(false);
  useEffect(() => {
    const unlisteners: UnlistenFn[] = [];
    let mounted = true;

    const setup = async () => {
      unlisteners.push(
        await listen<{ charId: string }>('overlay:shown', (ev) => {
          console.log('[useStageVoiceChat] Overlay shown, pausing Stage voice. charId:', ev.payload.charId);
          isOverlayActiveRef.current = true;
          // Stop everything so Overlay can take the microphone
          tts.stop();
          stt.stopListening();
          setIsVoiceActive(false);
          sessionRef.current = false;
          transcriptProcessedRef.current = false;
          lastTranscriptRef.current = '';
          dispatch(recordingStop());
          if (targetEmployeeId) {
            dispatch(resetTurn(targetEmployeeId));
          }
          // Sync cross-window state to prevent stale 'active' guard from blocking future starts
          voiceSession.setState('inactive', 'stage').catch((e: any) => {
            console.error('[useStageVoiceChat] Failed to sync voice session on overlay shown:', e);
          });
        })
      );
      unlisteners.push(
        await listen<{ charId: string }>('overlay:hidden', (ev) => {
          console.log('[useStageVoiceChat] Overlay hidden, Stage voice can resume. charId:', ev.payload.charId);
          isOverlayActiveRef.current = false;
          // Do NOT auto-restart voice — let the user explicitly start it again
          // But clear any stale state and ensure session state is reset
          transcriptProcessedRef.current = false;
          lastTranscriptRef.current = '';
          voiceSession.setState('sleeping', 'stage').catch((e: any) => {
            console.error('[useStageVoiceChat] Failed to sync voice session on overlay hidden:', e);
          });
        })
      );
    };

    if (mounted) {
      setup().catch((e) => console.error('[useStageVoiceChat] Failed to setup overlay listeners:', e));
    }

    return () => {
      mounted = false;
      safeUnlistenAll(unlisteners);
    };
  }, [tts, stt, dispatch, targetEmployeeId]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      sessionRef.current = false;
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      if (targetEmployeeId) {
        dispatch(resetTurn(targetEmployeeId));
      }
      // Stop wake word on unmount to prevent mic leak
      if (wakeWordListeningRef.current) {
        wakeWord.stopListening();
        wakeWordListeningRef.current = false;
      }
    };
  }, []);

  // ─── Live Chat: handle incoming stream chat messages ─────────────────
  const handleChatMessageRef = useRef<((msg: import('../services/live-chat-adapter').ChatMessage) => void) | undefined>(undefined);

  useEffect(() => {
    handleChatMessageRef.current = async (msg: import('../services/live-chat-adapter').ChatMessage) => {
      console.log('[LiveChat] Message from', msg.userName || msg.userId, ':', msg.text);

      try {
        // ── Memory-write fallback (livestream variant) ──────────────
        // Viewer chat can also contain "记住 X" intents (less common
        // but possible). Catch them so the LLM doesn't see them and
        // can't route to a third-party agent.
        const memFallback = await runMemoryFallback({
          text: msg.text,
          employees,
          modelState,
          channel: 'livestream',
          onWritten: (intent, id) => {
            const summary = `✅ 已记录直播观众记忆（${intent.type}）：${intent.content}（id: ${id}）`;
            dispatch(
              subtitleUpdated({
                id: `chat-mem-${Date.now()}`,
                employeeId: CEO_ID,
                employeeName: 'CEO',
                text: summary,
                timestamp: Date.now(),
              }),
            );
          },
        });
        if (memFallback.handled) return;

        // Classify intent for the chat message
        const context: HandlerContext = {
          text: msg.text,
          employees,
          messages: [],
          ceo: ceoEmployee ?? null,
          modelState,
        };

        const result = await classifyIntent(msg.text, context);
        const reply = result.reply;

        if (!reply) return; // No reply needed

        // Subtitle the incoming chat and reply
        dispatch(
          subtitleUpdated({
            id: `chat-${Date.now()}`,
            employeeId: CEO_ID,
            employeeName: `直播观众(${msg.userName || msg.userId})`,
            text: `${msg.text} → ${reply}`,
            timestamp: Date.now(),
          })
        );

        // Speak the reply if TTS is available
        if (tts && reply) {
          try {
            await tts.speak(reply);
          } catch {
            console.log('[LiveChat] TTS for chat reply failed (non-fatal)');
          }
        }
      } catch (err: any) {
        console.log('[LiveChat] Failed to classify chat message:', err?.message);
      }
    };
  }, [employees, ceoEmployee, modelState, dispatch, tts]);

  // LiveChatAdapter lifecycle: start/stop polling when live mode changes
  useEffect(() => {
    if (isLive) {
      if (!chatAdapterRef.current) {
        chatAdapterRef.current = new LiveChatAdapter();
      }
      chatAdapterRef.current.startPolling('live', (msg) => {
        handleChatMessageRef.current?.(msg);
      });
      console.log('[useStageVoiceChat] Live chat polling started');
    } else {
      if (chatAdapterRef.current) {
        chatAdapterRef.current.stopPolling();
        chatAdapterRef.current = null;
      }
      console.log('[useStageVoiceChat] Live chat polling stopped');
    }

    return () => {
      if (chatAdapterRef.current) {
        chatAdapterRef.current.stopPolling();
        chatAdapterRef.current = null;
      }
    };
  }, [isLive]);

  // Hijack effect: when overlay takes over voice, fully shut down stage engine
  useEffect(() => {
    if (isHijacked) {
      console.log('[useStageVoiceChat] Engine hijacked by overlay — shutting down');
      stt.stopListening();
      tts.stop();
      if (idleTimerRef.current) {
        clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      sessionRef.current = false;
      setIsVoiceActive(false);
      dispatch(recordingStop());
      stt.clearTranscript();
      transcriptProcessedRef.current = false;
      lastTranscriptRef.current = '';
      // Stop wake word so overlay can take the microphone
      if (wakeWordListeningRef.current) {
        wakeWord.stopListening();
        wakeWordListeningRef.current = false;
      }
    }
  }, [isHijacked]);

  return {
    // State
    isVoiceActive: isHijacked ? false : isVoiceActive,
    isProcessing: isHijacked ? false : (stt.isProcessing || stt.isListening),
    isSpeaking: isHijacked ? false : tts.isSpeaking,
    isWakeWordListening: isHijacked ? false : wakeWord.isListening,
    interimTranscript: isHijacked ? '' : stt.interimTranscript,
    voiceTarget,
    takeoverTarget,

    // Actions
    startVoiceInput,
    stopVoiceInput,
    sendTextInput,
    takeover,
    releaseTakeover,
    setVoiceTarget,

    // v1.0.28+ bug 027 follow-up — surface the same `useTTS` instance
    // that drives the auto-read-aloud behaviour here, so any chat
    // surface can stop the current utterance (or queue a new one)
    // without spawning a second TTS provider. Two independent
    // useTTS instances used to fight for `window.speechSynthesis`
    // and left the user with "still talking but no button to stop
    // it" on the CEO surface — a §10 "single mechanism" violation.
    // The bundled TTS still respects the isHijacked overlay-takeover
    // gate below: when the overlay owns the voice session we
    // return a no-op speak + a forced-stop so host components
    // can't double-speak over the overlay.
    tts: {
      isSpeaking: isHijacked ? false : tts.isSpeaking,
      currentText: isHijacked ? null : tts.currentText,
      // v1.0.28+ bug 028 — mirror `currentMessageId` from the
      // underlying useTTS so MessageActions can identify the
      // playing row by id (not by text) and stop flashing every
      // duplicate row in lockstep.
      currentMessageId: isHijacked ? null : tts.currentMessageId,
      speak: isHijacked ? async () => undefined : tts.speak,
      stop: isHijacked ? () => undefined : tts.stop,
    },
  };
}
