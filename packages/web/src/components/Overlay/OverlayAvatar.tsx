// file-length-exempt: OverlayAvatar.tsx: 单组件 1006 行（VRM/Live2D 渲染 + 语音驱动 + 截图 + 透明度控制）；拆需要先抽象 <AvatarStage> 通用接口，v1.2+ 处理

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { listen, emitTo, type UnlistenFn } from '@/services/tauri';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState } from '../../store';
import { updateSettings } from '../../store/settingsSlice';
import { loadSettings, saveSettings } from '../../services/settings';
import { invoke } from '../../services/tauri';
import { safeUnlistenAll } from '../../services/tauriUnlisten';
import { useAvatarSpeech } from '../../hooks/useAvatarSpeech';
import { useSTT } from '../../hooks/useSTT';
import { useTTS } from '../../hooks/useTTS';
import { useResolvedVoiceConfig } from '../../hooks/useResolvedVoiceConfig';
import { listInstances, type ModelInstance } from '../../services/aigc';
import { useWakeWord } from '../../hooks/useWakeWord';
import { useVoiceSession } from '../../hooks/useVoiceSession';
import StageErrorBoundary from '../avatar/StageErrorBoundary';
import { ImageAvatar } from '../avatar/ImageAvatar';
import type { AvatarParams } from '../../services/character';
import type { Employee } from '@clawdao/shared-types';
import { normalizeAvatarType } from '@clawdao/shared-types';
import { isVoiceStopCommand } from '../../services/voiceCommands';
import {
  Cog6ToothIcon,
  MicrophoneIcon,
  XMarkIcon,
  ArrowsPointingOutIcon,
  MinusIcon,
  PlusIcon,
  CursorArrowRippleIcon,
  ChatBubbleLeftRightIcon,
  EyeIcon,
  EyeSlashIcon,
} from '@heroicons/react/24/solid';

// Lazy load the real-video stage so the player chunk is only fetched when needed.
const RealAvatarPlayer = React.lazy(() =>
  import('../avatar/RealAvatarPlayer').then((m) => ({ default: m.RealAvatarPlayer }))
);

/**
 * v1.0.39 —— VRM / Live2D 渲染器（及它们的 stub）已随专有 SDK 一并删除，
 * 形象类型只剩 `'real'` / `'none'`。历史值（`'vrm'` / `'live2d'`）
 * 在进入本组件时统一走 normalizeAvatarType() 降级为 `'none'`。
 */
type AvatarType = import('@clawdao/shared-types').AvatarType;

interface SpeakEvent {
  text: string;
}

interface StateEvent {
  avatarType: AvatarType;
  modelUrl: string | null;
  backgroundUrl: string | null;
  avatarParams?: AvatarParams;
  charId?: string;
}

interface AvatarStateFromRust {
  avatar_type: string;
  model_url: string;
  background_url: string;
}

const SIZE_STEP = 40;
const MIN_SIZE = 200;
const MAX_SIZE = 600;

/**
 * Overlay Avatar — v1.1.1
 *
 * Fixes:
 * - Force transparent background via injected <style> (!important)
 * - Manual drag via mousedown/mousemove + move_overlay_by_delta IPC
 * - Buttons are clickable (no drag region overlap)
 * - Dual-channel avatar sync: Rust state store + Tauri events
 * - Settings → opens character settings in main window
 * - Mic → direct STT in overlay (no main window switch)
 * - Chat button removed per v1.0.4 spec
 * - Wake word auto-start (v1.0.5)
 * - Real avatar support
 */
const OverlayAvatar: React.FC = () => {
  // Read character ID from injected global (reliable in dynamically-created windows)
  // getCurrentWebviewWindow() can fail in windows created from Rust, so we rely on
  // window.eval() injection in create_character_overlay_window_internal.
  const charId = useMemo(() => {
    const injected = (window as any).__OVERLAY_CHAR_ID__ as string | undefined;
    if (injected) {
      return injected;
    }
    // Fallback: try to parse from URL query string
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get('charId');
    if (fromUrl) {
      return fromUrl;
    }
    console.error('[Overlay] charId not found in window.__OVERLAY_CHAR_ID__ or URL');
    return 'default';
  }, []);

  const [avatarType, setAvatarType] = useState<AvatarType>('none');
  const [modelPath, setModelPath] = useState<string | null>(null);
  const [backgroundUrl, setBackgroundUrl] = useState<string | null>(null);
  const [subtitleText, setSubtitleText] = useState('');
  const [showSubtitle, setShowSubtitle] = useState(false);
  const [showControls, setShowControls] = useState(false);
  const [windowSize, setWindowSize] = useState({ width: 360, height: 480 });
  const [avatarParams, setAvatarParams] = useState<AvatarParams | undefined>(undefined);
  const [isDraggingAvatar, setIsDraggingAvatar] = useState(false);
  const { speak, stop } = useAvatarSpeech();
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const avatarDragStartRef = useRef<{ x: number; y: number; px: number; py: number } | null>(null);
  const isSendingRef = useRef(false);
  const isManuallyStoppedRef = useRef(false);
  const overlayEmployeeDataRef = useRef<Employee | null>(null);
  // Echo protection: ignore transcripts for 3s after TTS completes
  const recentlySpokeRef = useRef(false);
  // StrictMode guard: prevent double-processing ceo-reply events
  const processingCeoReplyRef = useRef(false);
  // Chat preview: local state instead of Redux ceoChat
  const [replyHistory, setReplyHistory] = useState<{ id: string; role: 'user' | 'assistant'; content: string }[]>([]);
  // Persistent transcript dedup: tracks ALL sent texts across the session
  const sentTextsSetRef = useRef(new Set<string>());
  // Monotonic sequence number for voice events (ordering + dedup)
  const voiceSeqRef = useRef(0);
  // Track last displayed reply text for content-level dedup
  const lastDisplayedReplyRef = useRef('');

  // Overlay has its own Redux store — employee data may be empty.
  // Fetch the character's employee record directly from Rust backend.
  const [overlayEmployeeData, setOverlayEmployeeData] = useState<Employee | null>(null);
  overlayEmployeeDataRef.current = overlayEmployeeData;

  useEffect(() => {
    const fetchEmployee = async () => {
      try {
        const emp = await invoke<Employee>('employee_get', { id: charId });
        console.log('[Overlay] Fetched employee for voice config:', emp?.id, emp?.name);
        setOverlayEmployeeData(emp);
      } catch (e) {
        console.error('[Overlay] Failed to fetch employee:', e);
      }
    };
    fetchEmployee();
  }, [charId]);

  // ─── STT (Speech-to-Text) ───
  const dispatch = useDispatch();
  const settings = useSelector((state: RootState) => state.settings.settings);
  const globalVoice = settings?.voice;
  const charIdRef = useRef(charId);
  charIdRef.current = charId;
  const modelEntries = useSelector((state: RootState) => state.model.entries);
  const aigcInstances = useSelector((state: RootState) => state.aigc.instances);
  const aigcPackages = useSelector((state: RootState) => state.aigc.packages);

  // Overlay window has its own Redux store, so aigcInstances may be empty.
  // Fetch running instances directly from Rust backend.
  const [localAigcInstances, setLocalAigcInstances] = useState<ModelInstance[]>([]);
  useEffect(() => {
    const fetchInstances = async () => {
      try {
        const instances = await listInstances();
        setLocalAigcInstances(instances);
      } catch (e) {
        console.error('[Overlay] Failed to list instances:', e);
      }
    };
    fetchInstances();
    const interval = setInterval(fetchInstances, 3000);
    return () => clearInterval(interval);
  }, []);

  // Merge Redux instances (if any) with locally fetched ones
  const effectiveAigcInstances = aigcInstances.length > 0 ? aigcInstances : localAigcInstances;

  // Chat preview in overlay
  const showChatPreview = (settings?.voice?.overlayShowChatPreview as boolean) ?? true;

  const toggleChatPreview = useCallback(() => {
    const next = !showChatPreview;
    // redux（浮窗自己的 store）
    dispatch(updateSettings({
      voice: { ...(settings?.voice || {}), overlayShowChatPreview: next } as Record<string, unknown>,
    }));
    // ⭐ v1.0.37 / plan 150：浮窗是**独立 webview ⇒ 独立 Redux store** ⇒
    //   它的 `settings` 是**浮窗启动时**读到的快照，不是主窗口的当前值。
    //   ⇒ 旧写法整份写回会把主窗口刚改的新设置**覆盖回磁盘**。
    //   ⇒ 必须**先读盘上的最新值再合并**这一个字段。
    //
    // ⚠️ 主窗口那边有 300ms 自动落盘（它写的是自己的完整状态）⇒ 浮窗改完
    //   再由主窗口改语音设置时，那个字段仍可能被主窗口的旧快照覆盖。
    //   这是**已知残留**（见 plan 150 §6 单列项），修它需要跨窗口的
    //   「按字段增量合并」机制 —— 超出本轮 scope。
    void (async () => {
      try {
        const latest = await loadSettings();
        await saveSettings({
          ...latest,
          voice: { ...(latest.voice || {}), overlayShowChatPreview: next } as Record<string, unknown>,
        });
      } catch (err) {
        console.warn('[Overlay] failed to persist overlayShowChatPreview:', err);
      }
    })();
  }, [showChatPreview, settings, dispatch]);

  // Shared voice config resolver (mirrors useStageVoiceChat exactly)
  // Overlay has its own Redux store — use the directly-fetched employee record
  // so voice config is always available regardless of Redux sync state.
  const {
    effectiveVoiceSettings: voice,
    resolvedSttLocalUrl,
    sttOptions,
    sttPlan,
    ttsOptions: overlayTtsOptions,
    stopCommands: overlayStopCommands,
    wakeWord: wakeWordText,
  } = useResolvedVoiceConfig(
    overlayEmployeeData,
    globalVoice as Record<string, unknown> | undefined,
    effectiveAigcInstances,
    modelEntries,
    aigcPackages,
  );

  const stt = useSTT(sttOptions);
  const tts = useTTS(overlayTtsOptions);

  // Log TTS config changes only (not every render)
  const lastTtsConfigRef = useRef('');
  const ttsConfigKey = `${overlayTtsOptions?.provider}-${overlayTtsOptions?.voice}`;
  if (lastTtsConfigRef.current !== ttsConfigKey) {
    console.log('[Overlay] TTS config changed, provider:', overlayTtsOptions?.provider, 'voice:', overlayTtsOptions?.voice);
    lastTtsConfigRef.current = ttsConfigKey;
  }

  // ─── Voice Session State (cross-window sync) ───
  const voiceSession = useVoiceSession();
  const isOverlaySessionActive = voiceSession.sessionState === 'active' && voiceSession.sessionSource === 'overlay';

  // ─── Wake Word ───
  const wakeWord = useWakeWord({
    autoStart: false,
    onWakeWord: async (event) => {
      console.log('[Overlay] ⭐ Wake word DETECTED for char:', charId, 'keyword:', event.keywordId, 'confidence:', event.confidence);
      // If user manually stopped mic, ignore wake word triggers
      if (isManuallyStoppedRef.current) {
        console.log('[Overlay] Wake word ignored — mic was manually stopped');
        return;
      }
      // Deduplicate: ignore if STT is already listening or processing
      if (stt.isListening || stt.isProcessing) {
        console.log('[Overlay] Wake word ignored — STT already active');
        return;
      }
      try {
        console.log('[Overlay] Wake word → showing overlay...');
        await invoke('show_character_overlay', { charId });
        console.log('[Overlay] Wake word → stopping avatar speech...');
        stop();
        tts.stop();
        setSubtitleText('我在听');
        setShowSubtitle(true);
        console.log('[Overlay] Wake word → starting STT...');
        await stt.startListening();
        console.log('[Overlay] Wake word → STT started successfully');
      } catch (e) {
        console.error('[Overlay] Wake word handling FAILED:', e);
        setSubtitleText('⚠️ 唤醒后启动失败');
        setShowSubtitle(true);
        setTimeout(() => setShowSubtitle(false), 3000);
      }
    },
  });

  // Sync wake word text to Rust backend whenever it changes
  useEffect(() => {
    const text = wakeWordText || '';
    invoke('voice_set_wake_word_text', { text }).catch((e: any) => {
      console.error('[Overlay] Failed to set wake word text:', e);
    });
  }, [wakeWordText]);

  // Show wake word error as subtitle when it changes
  useEffect(() => {
    if (wakeWord.error) {
      console.warn('[Overlay] Wake word error:', wakeWord.error);
      setSubtitleText(`⚠️ ${wakeWord.error}`);
      setShowSubtitle(true);
      const timer = setTimeout(() => setShowSubtitle(false), 8000);
      return () => clearTimeout(timer);
    }
  }, [wakeWord.error]);

  // Delayed wake word start to avoid initialization conflicts
  useEffect(() => {
    // Reset manual stop flag on mount so wake word works after overlay re-opens
    isManuallyStoppedRef.current = false;

    const timer = setTimeout(() => {
      // Set session to SLEEPING so Rust will emit wake-word-detected events.
      // Without this, should_emit_wake_event() returns false and wake word never fires.
      // IMPORTANT: await setState to ensure Rust has processed it before starting wake word.
      voiceSession.setState('sleeping', 'overlay').then(() => {
        console.log('[Overlay] Voice session set to SLEEPING, starting wake word...');
        return wakeWord.startListening();
      }).catch((e: any) => {
        console.error('[Overlay] Delayed wake word start failed:', e);
      });
    }, 2000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Listen for voice session state changes from Rust (cross-window sync)
  useEffect(() => {
    let unlistenFn: UnlistenFn | undefined;

    const setup = async () => {
      unlistenFn = await listen<{
        state: number;
        source: string;
        timestamp: number;
      }>('voice:session-changed', (ev) => {
        const { state, source } = ev.payload;
        console.log('[Overlay] voice:session-changed -> state:', state, 'source:', source);

        switch (state) {
          case 0: // Inactive
            wakeWord.stopListening().catch((e: any) => {
              console.error('[Overlay] Failed to stop wake word on Inactive:', e);
            });
            break;
          case 1: // Active — Stage is using voice, stop wake word to avoid mic contention
            wakeWord.stopListening().catch((e: any) => {
              console.error('[Overlay] Failed to stop wake word on Active:', e);
            });
            break;
          case 2: // Sleeping — can listen for wake word again
            if (!isManuallyStoppedRef.current) {
              wakeWord.startListening().catch((e: any) => {
                console.error('[Overlay] Failed to start wake word on Sleeping:', e);
              });
            }
            break;
        }
      });
    };

    setup();
    return () => {
      unlistenFn?.();
    };
  }, [wakeWord]);

  // Send transcribed text to main window for CEO LLM processing
  const lastSentTranscriptRef = useRef('');
  useEffect(() => {
    const text = stt.transcript?.trim();
    if (!text || stt.isListening || stt.isProcessing || isSendingRef.current) return;
    // Echo protection: skip transcripts right after TTS (catches speaker echo from TTS-to-STT leak)
    if (recentlySpokeRef.current) {
      console.log('[Overlay] Transcript ignored — recently spoke (echo protection)');
      stt.clearTranscript();
      return;
    }
    // Deduplicate: skip if same transcript was already sent (handles Web Speech API double-results)
    if (lastSentTranscriptRef.current === text) {
      console.log('[Overlay] Duplicate transcript detected, skipping send:', text.slice(0, 40));
      stt.clearTranscript();
      return;
    }

    // Voice stop command detection (supports custom commands from employee config)
    if (isVoiceStopCommand(text, overlayStopCommands)) {
      console.log('[Overlay] Stop command detected:', text);
      stt.stopListening();
      wakeWord.stopListening();
      tts.stop();
      voiceSession.setState('inactive', 'overlay');
      isManuallyStoppedRef.current = true;
      setSubtitleText('语音已关闭');
      setShowSubtitle(true);
      setTimeout(() => setShowSubtitle(false), 2000);
      stt.clearTranscript();
      return;
    }

    // Defensive: skip if text looks like raw JSON (STT parsing issue)
    if (text.startsWith('{') && text.endsWith('}')) {
      console.warn('[Overlay] STT returned raw JSON, skipping:', text);
      stt.clearTranscript();
      return;
    }

    // Persistent dedup: skip if text was ever sent in this session
    if (sentTextsSetRef.current.has(text)) {
      console.log('[Overlay] Transcript ignored — already sent in session:', text.slice(0, 40));
      stt.clearTranscript();
      return;
    }
    sentTextsSetRef.current.add(text);

    isSendingRef.current = true;

    const send = async () => {
      try {
        lastSentTranscriptRef.current = text;
        setReplyHistory(prev => [...prev.slice(-2), { id: `user-${Date.now()}`, role: 'user', content: text }]);
        const currentCharId = charIdRef.current;
        const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const seq = ++voiceSeqRef.current;
        console.log('[Overlay] STT transcript, sending to CEO via main:', text, 'char:', currentCharId, 'requestId:', requestId, 'seq:', seq);

        await emitTo({ kind: 'WebviewWindow', label: 'main' }, 'overlay:voice-to-ceo', {
          text,
          charId: currentCharId,
          requestId,
          seq,
        }).catch(() => {});
      } finally {
        stt.clearTranscript();
        isSendingRef.current = false;
      }
    };

    send();
  }, [stt.transcript, stt.isListening, stt.isProcessing]);

  // Notify Stage that overlay is active (component mounted = overlay shown)
  useEffect(() => {
    console.log('[Overlay] Component mounted, sending overlay:shown');
    return () => {
      console.log('[Overlay] Component unmounting, cleanup all voice resources');
      // Stop all voice resources to prevent mic lock and resource leaks
      stt.stopListening();
      tts.stop();
      wakeWord.stopListening();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─── 1. Force transparent background ───
  useEffect(() => {
    const styleId = 'overlay-transparent-style';
    if (document.getElementById(styleId)) return;

    const style = document.createElement('style');
    style.id = styleId;
    style.textContent = `
      html, body, #root {
        background: transparent !important;
        margin: 0 !important;
        padding: 0 !important;
      }
    `;
    document.head.appendChild(style);
    console.log('[Overlay] Injected transparent background style');

    return () => {
      style.remove();
    };
  }, []);

  // ─── 2. Avatar state sync ───
  // NOTE: Use mounted flag to prevent StrictMode from leaking async listeners.
  useEffect(() => {
    let mounted = true;
    const unlisteners: UnlistenFn[] = [];

    const setup = async () => {
      // Listen for real-time events
      const u1 = await listen<StateEvent>('avatar:state', (ev) => {
        if (!mounted) return;
        // Defensive: ignore events meant for other overlay windows
        if (ev.payload.charId && ev.payload.charId !== charId) return;
        setAvatarType(normalizeAvatarType(ev.payload.avatarType));
        setModelPath(ev.payload.modelUrl);
        setBackgroundUrl(ev.payload.backgroundUrl ?? null);
        setAvatarParams(ev.payload.avatarParams);
      });
      if (mounted) unlisteners.push(u1);

      const u2 = await listen<SpeakEvent>('avatar:speak', (ev) => {
        if (!mounted) return;
        const { text } = ev.payload;
        setSubtitleText(text);
        setShowSubtitle(true);
        speak(text); // lip-sync animation ONLY
        // NOTE: do NOT call tts.speak() here — avatar:speak is emitted BY useTTS
        // to drive lip-sync. Calling tts.speak() would create an infinite loop.
      });
      if (mounted) unlisteners.push(u2);

      const u3 = await listen('avatar:stop', () => {
        if (!mounted) return;
        stop();
        tts.stop();
        setShowSubtitle(false);
      });
      if (mounted) unlisteners.push(u3);

      // Listen for CEO reply from main window (Redux sync + subtitle + lip-sync + TTS)
      const u4 = await listen<{ text: string; requestId?: string; seq?: number }>('overlay:ceo-reply', async (ev) => {
        if (!mounted) return;
        const { text, requestId, seq } = ev.payload;
        // StrictMode guard: prevent double-processing from leaked listeners
        if (processingCeoReplyRef.current) {
          console.log('[Overlay] ceo-reply ignored — already processing');
          return;
        }
        // Seq check: discard stale / out-of-order replies
        if (seq !== undefined && seq < voiceSeqRef.current) {
          console.log('[Overlay] ceo-reply ignored — stale seq:', seq, '<', voiceSeqRef.current);
          return;
        }
        // Content-level dedup: skip if same text as last displayed reply
        if (lastDisplayedReplyRef.current === text) {
          console.log('[Overlay] ceo-reply ignored — duplicate content:', text.slice(0, 40));
          return;
        }
        processingCeoReplyRef.current = true;
        if (!text) {
          processingCeoReplyRef.current = false;
          return;
        }
        try {
          setSubtitleText(text);
          setShowSubtitle(true);
          speak(text); // lip-sync animation
          // STT is automatically paused by useSTT when avatar:speak is emitted;
          // wake word is automatically paused by useWakeWord and resumes after cooldown.
          stt.clearTranscript();
          console.log('[Overlay] CEO reply received, calling TTS:', text.slice(0, 40), 'requestId:', requestId);
          recentlySpokeRef.current = true;
          try {
            await tts.speak(text);
            // Keep echo guard active for 5s after TTS stops to catch residual audio
            setTimeout(() => { recentlySpokeRef.current = false; }, 5000);
            // NOTE: we do NOT auto-restart STT here.
            // useSTT pauses on avatar:speak and does NOT auto-resume.
            // STT must be restarted by explicit user action (wake word or mic button).
          } catch (e: any) {
            console.error('[Overlay] TTS speak failed:', e);
            recentlySpokeRef.current = false;
          }
          lastDisplayedReplyRef.current = text;
          setReplyHistory(prev => [...prev.slice(-2), { id: `ceo-${Date.now()}`, role: 'assistant', content: text }]);
        } finally {
          processingCeoReplyRef.current = false;
          // After TTS finishes, return voice session to SLEEPING so wake word works again.
          // This also changes the button from "processing" back to a clear "ready" state.
          voiceSession.setState('sleeping', 'overlay');
        }
      });
      if (mounted) unlisteners.push(u4);

      // Query Rust for current state (reliable fallback)
      try {
        const state = await invoke<AvatarStateFromRust>('get_character_avatar_state', { charId });
        if (!mounted) return;
        const type = normalizeAvatarType(state.avatar_type);
        const url = state.model_url || null;
        const bgUrl = state.background_url || null;
        if (type !== 'none' || url) {
          setAvatarType(type);
          setModelPath(url);
          setBackgroundUrl(bgUrl);
        }
      } catch (e) {
        console.error('[Overlay] get_character_avatar_state failed:', e);
      }

      // Request main window to push state again
      try {
        await emitTo({ kind: 'WebviewWindow', label: 'main' }, 'avatar:request_state', { charId });
      } catch (e) {
        console.error('[Overlay] emitTo main failed:', e);
      }
    };

    setup();
    return () => {
      mounted = false;
      safeUnlistenAll(unlisteners);
    };
  }, [speak, stop]);

  // ─── 3. Handlers (use invoke with charId — getCurrentWebviewWindow() is unreliable) ───
  const handleHide = useCallback(async () => {
    try {
      await invoke('hide_character_overlay', { charId });
    } catch (e) {
      console.error('[OverlayAvatar] Hide failed:', e);
    }
  }, [charId]);

  const handleResize = useCallback(async (delta: number) => {
    try {
      const newWidth = Math.max(MIN_SIZE, Math.min(MAX_SIZE, windowSize.width + delta));
      const newHeight = Math.max(MIN_SIZE, Math.min(MAX_SIZE, windowSize.height + delta));
      await invoke('resize_character_overlay', { charId, width: newWidth, height: newHeight });
      setWindowSize({ width: newWidth, height: newHeight });
    } catch (e) {
      console.error('[OverlayAvatar] Resize failed:', e);
    }
  }, [charId, windowSize]);

  const handleReset = useCallback(async () => {
    try {
      // Reset to default size and position via Rust command
      await invoke('resize_character_overlay', { charId, width: 400, height: 500 });
      // Move overlay is not per-character yet; use move_character_overlay_by_delta from current position
      const bounds = await invoke<{ x: number; y: number } | null>('get_character_overlay_bounds', { charId });
      if (bounds) {
        await invoke('move_character_overlay_by_delta', { charId, deltaX: 100 - bounds.x, deltaY: 100 - bounds.y });
      }
      setWindowSize({ width: 400, height: 500 });
    } catch (e) {
      console.error('[OverlayAvatar] Reset failed:', e);
    }
  }, [charId]);

  // ─── 4. Window drag (move the whole overlay window) ───
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-no-drag]')) return;
    // When dragging avatar inside the window, don't move the window
    if (isDraggingAvatar) return;
    // Allow drag on the drag handle bar and empty areas, but not on the 3D/2D canvas
    if (target.tagName === 'CANVAS') return;
    dragStartRef.current = { x: e.screenX, y: e.screenY };
  }, [isDraggingAvatar]);

  const handleMouseMove = useCallback((e: React.MouseEvent) => {
    // Avatar inner drag
    if (avatarDragStartRef.current && isDraggingAvatar) {
      const dx = e.clientX - avatarDragStartRef.current.x;
      const dy = e.clientY - avatarDragStartRef.current.y;
      const newPx = avatarDragStartRef.current.px + dx;
      const newPy = avatarDragStartRef.current.py + dy;
      const updatedParams = { ...(avatarParams || {}), positionX: newPx, positionY: newPy };
      setAvatarParams(updatedParams);
      // Emit to main window for persistence
      emitTo({ kind: 'WebviewWindow', label: 'main' }, 'avatar:params_changed', updatedParams).catch((err) => {
        console.error('[Overlay] Failed to emit params change:', err);
      });
      return;
    }
    // Window drag — use invoke with charId (getCurrentWebviewWindow is unreliable)
    if (!dragStartRef.current) return;
    const dx = e.screenX - dragStartRef.current.x;
    const dy = e.screenY - dragStartRef.current.y;
    if (Math.abs(dx) > 0 || Math.abs(dy) > 0) {
      invoke('move_character_overlay_by_delta', { charId, deltaX: dx, deltaY: dy }).catch((err) => {
        console.error('[Overlay] Drag move failed:', err);
      });
      dragStartRef.current = { x: e.screenX, y: e.screenY };
    }
  }, [isDraggingAvatar, avatarParams]);

  const handleMouseUp = useCallback(() => {
    if (avatarDragStartRef.current) {
      avatarDragStartRef.current = null;
    }
    dragStartRef.current = null;
  }, []);

  // Avatar inner drag handlers
  const handleAvatarMouseDown = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if (!isDraggingAvatar) return;
    e.stopPropagation();
    avatarDragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      px: avatarParams?.positionX || 0,
      py: avatarParams?.positionY || 0,
    };
  }, [isDraggingAvatar, avatarParams]);

  const handleAvatarMouseMove = useCallback((e: React.MouseEvent) => {
    if (!avatarDragStartRef.current || !isDraggingAvatar) return;
    e.stopPropagation();
    const dx = e.clientX - avatarDragStartRef.current.x;
    const dy = e.clientY - avatarDragStartRef.current.y;
    const newPx = avatarDragStartRef.current.px + dx;
    const newPy = avatarDragStartRef.current.py + dy;
    const updatedParams = { ...(avatarParams || {}), positionX: newPx, positionY: newPy };
    setAvatarParams(updatedParams);
    emitTo({ kind: 'WebviewWindow', label: 'main' }, 'avatar:params_changed', updatedParams).catch((err) => {
      console.error('[Overlay] Failed to emit params change:', err);
    });
  }, [isDraggingAvatar, avatarParams]);

  const handleAvatarMouseUp = useCallback(() => {
    avatarDragStartRef.current = null;
  }, []);

  return (
    <div
      className="h-screen w-screen overflow-hidden select-none"
      style={{ background: 'transparent' }}
      onMouseEnter={() => setShowControls(true)}
      onMouseLeave={() => setShowControls(false)}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
    >
      {/* Drag handle visual indicator — top bar */}
      <div
        className="absolute top-0 left-0 right-0 h-10 z-30 cursor-grab active:cursor-grabbing"
      >
        <div
          className={`absolute top-3 left-1/2 -translate-x-1/2 w-10 h-1 rounded-full bg-white/30 transition-opacity duration-300 ${
            showControls ? 'opacity-100' : 'opacity-0'
          }`}
        />
        {/* Wake word status indicator */}
        <div
          className={`absolute top-2 right-3 w-2 h-2 rounded-full transition-all duration-300 ${
            wakeWord.isListening
              ? 'bg-green-400 shadow-[0_0_6px_rgba(74,222,128,0.6)]'
              : wakeWord.error
                ? 'bg-red-400 shadow-[0_0_6px_rgba(248,113,113,0.6)]'
                : 'bg-gray-500/50'
          }`}
          title={
            wakeWord.isListening
              ? '唤醒词监听中'
              : wakeWord.error
                ? `❌ ${wakeWord.error}`
                : '唤醒词已暂停'
          }
        />
      </div>

      {/* Content area — drag events bubble from here except canvas */}
      <div
        className={`absolute inset-1 top-10 rounded-2xl border border-white/20 overflow-hidden ${
          isDraggingAvatar ? 'cursor-move' : ''
        }`}
        onMouseDown={handleAvatarMouseDown}
        onMouseMove={handleAvatarMouseMove}
        onMouseUp={handleAvatarMouseUp}
        onMouseLeave={handleAvatarMouseUp}
      >
        {/* Semi-transparent backdrop */}
        <div className="absolute inset-0 bg-black/20 pointer-events-none" />

        {/* Avatar rendering — v1.0.39 起只剩 B2 真实视频 / 无形象两条路径；
            v1.0.40 新增「图片形象」（2D 照片，按语音状态动效） */}
        {avatarType === 'real' && (
          <StageErrorBoundary stageName="Real Avatar">
            <React.Suspense fallback={null}>
              <RealAvatarPlayer videoUrl={modelPath} className="w-full h-full" />
            </React.Suspense>
          </StageErrorBoundary>
        )}
        {avatarType === 'image' && (
          <StageErrorBoundary stageName="Image Avatar">
            <ImageAvatar
              imageUrl={modelPath}
              turnState={tts.isSpeaking ? 'SPEAKING' : stt.isListening ? 'LISTENING' : null}
              name={overlayEmployeeData?.name}
              className="w-full h-full"
            />
          </StageErrorBoundary>
        )}
        {avatarType === 'none' && (
          <div className="flex items-center justify-center h-full text-white/50 text-sm select-none relative z-10">
            <div className="text-center">
              <div className="text-4xl mb-3 opacity-60">🎭</div>
              <p>请在主窗口选择形象</p>
            </div>
          </div>
        )}
      </div>

      {/* Subtitle bubble */}
      {showSubtitle && (
        <div
          className={`absolute top-10 left-1/2 -translate-x-1/2 px-4 py-2.5 rounded-2xl bg-black/70 backdrop-blur-md shadow-lg border border-white/10 max-w-[280px] text-center z-10 transition-opacity duration-300 pointer-events-none ${
            showControls ? 'opacity-100' : 'opacity-80'
          }`}
        >
          <p className="text-sm text-white leading-relaxed">{subtitleText}</p>
        </div>
      )}

      {/* Chat preview — latest messages with scroll */}
      {showChatPreview && replyHistory.length > 0 && (
        <div
          className={`absolute top-24 left-1/2 -translate-x-1/2 z-10 w-[280px] transition-opacity duration-300 ${
            showControls ? 'opacity-100' : 'opacity-80'
          }`}
        >
          <div className="flex flex-col gap-1 px-3 py-2 rounded-xl bg-black/50 backdrop-blur-sm border border-white/10 max-h-[120px] overflow-y-auto">
            {replyHistory.map((msg) => (
              <div
                key={msg.id}
                className="text-xs text-white/80 leading-relaxed"
                title={msg.content}
              >
                <span className="text-white/50 font-medium">
                  {msg.role === 'user' ? '你' : 'CEO'}:
                </span>{' '}
                <span className="line-clamp-2">
                  {msg.content.length > 60 ? `${msg.content.slice(0, 60)}...` : msg.content}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Controls toolbar — bottom center, data-no-drag prevents drag start */}
      <div
        data-no-drag
        className={`absolute bottom-4 left-1/2 -translate-x-1/2 z-20 transition-all duration-200 ${
          showControls ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2 pointer-events-none'
        }`}
      >
        <div className="flex items-center gap-1 px-2 py-1.5 rounded-2xl bg-black/50 backdrop-blur-md border border-white/10">
          {/* Session shortcut → open main window stage view */}
          <button
            onClick={async () => {
              await invoke('show_main_window').catch(() => {});
              await emitTo({ kind: 'WebviewWindow', label: 'main' }, 'overlay:open-stage', {});
            }}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-white/70 hover:text-white hover:bg-white/10 transition-colors"
            title="打开舞台"
          >
            <ChatBubbleLeftRightIcon className="w-3.5 h-3.5" />
          </button>

          {/* Settings → open main window character settings */}
          <button
            onClick={async () => {
              try {
                await emitTo({ kind: 'WebviewWindow', label: 'main' }, 'overlay:open-character-settings', { charId });
              } catch (e) {
                console.error('[Overlay] Settings action failed:', e);
              }
            }}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-white/70 hover:text-white hover:bg-white/10 transition-colors"
            title="员工设置"
          >
            <Cog6ToothIcon className="w-3.5 h-3.5" />
          </button>

          {/* Chat preview toggle */}
          <button
            onClick={toggleChatPreview}
            className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors ${
              showChatPreview
                ? 'text-sky-300 bg-sky-500/20'
                : 'text-white/70 hover:text-white hover:bg-white/10'
            }`}
            title={showChatPreview ? '隐藏对话预览' : '显示对话预览'}
          >
            {showChatPreview ? (
              <EyeIcon className="w-3.5 h-3.5" />
            ) : (
              <EyeSlashIcon className="w-3.5 h-3.5" />
            )}
          </button>

          <button
            onClick={async () => {
              // Unified state machine: always check actual STT state, not voiceSession
              if (stt.isListening) {
                // Stop session — close mic, TTS, all voice resources
                console.log('[Overlay] Mic button clicked — stopping STT (was listening)');
                stt.stopListening();
                stt.clearTranscript();
                wakeWord.stopListening();
                tts.stop();
                voiceSession.setState('inactive', 'overlay');
                recentlySpokeRef.current = false;
                isManuallyStoppedRef.current = true;
                setSubtitleText('语音已关闭');
                setShowSubtitle(true);
                setTimeout(() => setShowSubtitle(false), 2000);
              } else {
                isManuallyStoppedRef.current = false;
                // Check STT configuration —— ⭐ v1.0.34 / plan 097：
                // 判据改成「**实际生效**的方案」而不是「配置的 provider」。
                //
                // 修复前用的是 `voice?.sttProvider`（配置值）⇒ 配置不完整时
                // **直接不让开麦**；但现在有降级链 ⇒ 配置不完整时其实已经
                // 降级到浏览器默认（可用）⇒ 再拦一次就是白拦。
                const provider = sttPlan.active?.provider ?? 'web-speech-api';
                const hasConfig = Boolean(sttPlan.active);
                if (!hasConfig) {
                  setSubtitleText('⚠️ 语音识别未配置，请先设置');
                  setShowSubtitle(true);
                  setTimeout(() => setShowSubtitle(false), 3000);
                  return;
                }
                console.log('[Overlay] Mic button clicked — starting STT, provider:', provider, 'localUrl:', resolvedSttLocalUrl);
                // Force-reset any stale state before starting
                stt.clearTranscript();
                if (stt.isListening) {
                  console.log('[Overlay] STT was still listening — forcing stop before restart');
                  stt.stopListening();
                }
                voiceSession.setState('active', 'overlay');
                setSubtitleText('正在启动语音...');
                setShowSubtitle(true);
                try {
                  await stt.startListening();
                  setSubtitleText('我在听');
                } catch (e) {
                  console.error('[Overlay] STT start failed:', e);
                  setSubtitleText(`⚠️ 启动失败: ${e instanceof Error ? e.message : String(e)}`);
                  setTimeout(() => setShowSubtitle(false), 3000);
                }
              }
            }}
            className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors relative ${
              stt.isListening
                ? 'text-red-300 bg-red-500/20 animate-pulse'
                : tts.isSpeaking
                  ? 'text-amber-300 bg-amber-500/20'
                  : 'text-white/40 hover:text-white/70 hover:bg-white/10'
            }`}
            title={
              stt.isListening
                ? '聆听中...'
                : tts.isSpeaking
                  ? '回复中...'
                  : '语音输入'
            }
          >
            <div className="relative">
              <MicrophoneIcon className="w-3.5 h-3.5" />
              {/* Slash = mic is inactive (not listening and not speaking) */}
              {!stt.isListening && !tts.isSpeaking && (
                <span className="absolute inset-0 flex items-center justify-center">
                  <span className="block w-[1px] h-4 bg-current rotate-45" />
                </span>
              )}
            </div>
            {stt.isListening && (
              <span className="absolute -top-1 -right-1 w-2 h-2 bg-red-500 rounded-full animate-ping" />
            )}
          </button>

          <div className="w-px h-4 bg-white/10 mx-0.5" />

          <button
            onClick={() => handleResize(-SIZE_STEP)}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-white/70 hover:text-white hover:bg-white/10 transition-colors"
            title="缩小"
          >
            <MinusIcon className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={() => handleResize(SIZE_STEP)}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-white/70 hover:text-white hover:bg-white/10 transition-colors"
            title="放大"
          >
            <PlusIcon className="w-3.5 h-3.5" />
          </button>

          <div className="w-px h-4 bg-white/10 mx-0.5" />

          <button
            onClick={handleReset}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-white/70 hover:text-white hover:bg-white/10 transition-colors"
            title="重置"
          >
            <ArrowsPointingOutIcon className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={handleHide}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-white/50 hover:text-red-300 hover:bg-red-500/20 transition-colors"
            title="关闭"
          >
            <XMarkIcon className="w-3.5 h-3.5" />
          </button>

          <div className="w-px h-4 bg-white/10 mx-0.5" />

          {/* Avatar drag position toggle */}
          <button
            onClick={() => setIsDraggingAvatar(!isDraggingAvatar)}
            className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors ${
              isDraggingAvatar
                ? 'text-sky-300 bg-sky-500/20'
                : 'text-white/70 hover:text-white hover:bg-white/10'
            }`}
            title={isDraggingAvatar ? '退出位置调整' : '调整形象位置'}
          >
            <CursorArrowRippleIcon className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};

export default OverlayAvatar;
