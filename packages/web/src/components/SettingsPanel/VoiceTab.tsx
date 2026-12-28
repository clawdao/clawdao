// @ts-nocheck
import React, { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../../store';
import { updateSettings } from '../../store/settingsSlice';
import { isWebSpeechSynthesisSupported } from '../../services/tts';
import { isWebSpeechSupported, getWebSpeechUnsupportedReason } from '../../services/stt';
import { resolveEntryApiKey, createModelEntry, type ModelEntry } from '../../services/llm';
import { useSTT } from '../../hooks/useSTT';
import { useTTS } from '../../hooks/useTTS';
import { sttLocalUrlForEntry } from '../../services/stt-endpoint';
// ⭐ v1.0.34 / plan 097 —— 语音配置解析收敛到共享 hook（与老板页 / 员工会话页
//   / 浮窗**同一份**规则），并产出「实际生效的识别方式」+ 降级备选。
import { useResolvedVoiceConfig } from '../../hooks/useResolvedVoiceConfig';
import { sttProviderLabel } from '../../services/stt-provider';
// ⭐ v1.0.37 / plan 150 F5 —— 「下载并准备」本地语音模型（SenseVoice）。
import { installSttModel } from '../../services/sttModelInstall';
// ⭐ v1.0.37 / plan 151 —— 本地语音服务的生命周期（自动拉起 + 启停 + 真实状态）。
import { useLocalSttService } from '../../hooks/useLocalSttService';
import { OmniVoiceInstallSection } from './OmniVoiceInstallSection';
import { VoiceLocalModelsCard } from './VoiceLocalModelsCard';
import { VoiceVadSection } from './VoiceVadSection';
// ⭐ plan 197 §28 —— 统一卡片壳（标题 + 一句话说明 + 可折叠），样式唯一的出处。
import { VoiceCard } from './VoiceCard';
// 「条目 → 模型包」的**唯一**转换口（与「模型管理」页共用一份）。
import { toModelPackage } from '../../services/modelPackage';
import { addModel, updateModel, persistModels } from '../../store/modelSlice';
import { launchModel, killModel } from '../../store/aigcSlice';

/** ⭐ SenseVoice 模型条目的**稳定 id**（重复点「下载并准备」不会多出一条）。 */
const SENSEVOICE_ENTRY_ID = 'local-stt-sensevoice';
/** SenseVoice 专用的桥接脚本（ONNX 后端：识别 + VAD，标点由 SenseVoice 自带）。 */
const SENSEVOICE_BRIDGE_SCRIPT = 'funasr_sensevoice_onnx_bridge.py';

/**
 * ⭐ 用安装结果拼一条模型条目（plan 150 F5）。
 *
 * ⭐ `configJson.bridgeScript` 是**关键**：它让 `toModelPackage()` 知道
 *   该起哪个桥接脚本（默认是 paraformer 的 `funasr_http_bridge.py`）。
 */
function buildSenseVoiceEntry(result: {
  pythonPath: string;
  modelDir: string;
  bridgeScript: string;
}): ModelEntry {
  return {
    ...createModelEntry({
      name: 'SenseVoiceSmall',
      title: 'SenseVoiceSmall 本地语音识别',
      description: '本地运行的语音识别模型（ONNX 推理，自带标点），支持中英日韩。',
      version: '1.0.0',
      type: 'stt',
      category: 'local',
      models: ['SenseVoiceSmall'],
      defaultModel: 'SenseVoiceSmall',
      capabilities: ['speech-recognition'],
      installStatus: 'installed',
      enabled: true,
      localPath: result.modelDir,
      functions: ['asr'],
      configJson: {
        name: 'local-stt-sensevoice',
        functions: ['asr'],
        bridgeScript: SENSEVOICE_BRIDGE_SCRIPT,
        // ⭐ **显式声明启动契约**（plan 151）：ClawDao 自管运行时
        //   ⇒ 入口是自管 venv 里的 python 绝对路径，参数是桥接脚本 + 模型目录。
        //   `toModelPackage()` 看到 entryArgs 里有 `${PORT}` 就会**尊重这份声明**。
        easyServer: {
          entry: result.pythonPath,
          entryArgs: [
            result.bridgeScript,
            '--model-dir',
            `${result.modelDir}/sensevoice`,
            '--vad-dir',
            `${result.modelDir}/vad`,
            '--port',
            '${PORT}',
          ],
          envs: [],
        },
      },
    }),
    id: SENSEVOICE_ENTRY_ID,
  };
}


export const VoiceTab: React.FC = () => {
  const { t } = useTranslation();
  const dispatch = useDispatch<AppDispatch>();
  const settings = useSelector((state: RootState) => state.settings.settings);
  const voice = settings?.voice;
  const modelEntries = useSelector((state: RootState) => state.model.entries);
  const aigcInstances = useSelector((state: RootState) => state.aigc.instances);
  const aigcPackages = useSelector((state: RootState) => state.aigc.packages);
  // ⭐ v1.0.37 / plan 151 —— 启动失败的原因（之前被吞了 ⇒ 用户只看到「未运行」）。
  const aigcError = useSelector((state: RootState) => state.aigc.error);
  const sttEngines = modelEntries.filter((e) => e.type === 'stt' && e.enabled);
  const ttsEngines = modelEntries.filter((e) => e.type === 'tts' && e.enabled);

  const [testText, setTestText] = useState(t('settings.voice.defaultTestText') || '你好，这是一段测试语音。');

  // ⭐ v1.0.37 / plan 150 F5 —— 「下载并准备」的忙碌态 + 结果文案。
  const [installing, setInstalling] = useState(false);
  const [installMessage, setInstallMessage] = useState<string | null>(null);

  const updateVoice = (partial: Partial<typeof voice>) => {
    dispatch(updateSettings({ voice: { ...voice, ...partial } as typeof voice }));
  };

  /**
   * ⭐ 选中一个**本地** STT 条目（写规则的**唯一**一份）。
   *
   * ⭐ 为什么不复用 `handleSttModelChange(entry.id)`：那个函数按 id 去
   *   `modelEntries` 里找条目 ⇒ 刚注册的新条目**还不在**闭包快照里
   *   ⇒ 会静默 return ⇒ 选不中。
   */
  const applyLocalSttEntry = (entry: ModelEntry) => {
    updateVoice({
      sttProvider: 'funasr-local',
      sttEngineId: entry.id,
      sttApiKey: undefined,
      sttBaseUrl: undefined,
      sttModel: undefined,
      // ⭐ 写规则只有一份（services/stt-endpoint.ts 的 `sttLocalUrlForEntry`）：
      //   v1.0.37 / plan 150 起**不再写死端口**（10095 那种没人监听的端口）
      //   ⇒ 只写用户显式配了的 `entry.localUrl`，其余运行时从活着的实例解析。
      sttLocalUrl: sttLocalUrlForEntry(entry),
    });
  };

  /**
   * 切换识别方案。
   *
   * ⭐ v1.0.37 / plan 151：**切走时把旧的本地服务停掉**。
   *   否则用户从 SenseVoice 切到浏览器默认，那个 python 进程还在后台占着端口
   *   （用户原话：「要考虑下次关闭或回收，避免启动了一堆」）。
   */
  const handleSttModelChange = (value: string) => {
    // 切走 ⇒ 停掉当前那个本地引擎（只停本地模型，不碰云端）。
    const prevId = voice?.sttEngineId;
    if (prevId && prevId !== value) {
      const prev = modelEntries.find((e) => e.id === prevId);
      if (prev && prev.category === 'local') {
        dispatch(killModel(prevId));
        updateVoice({ sttLocalAutoStart: false });
      }
    }
    if (value === 'web-speech-api') {
      updateVoice({
        sttProvider: 'web-speech-api',
        sttEngineId: undefined,
        sttApiKey: undefined,
        sttBaseUrl: undefined,
        sttModel: undefined,
        sttLocalUrl: undefined,
        sttLocalModelPath: undefined,
      });
      return;
    }
    const entry = modelEntries.find((e) => e.id === value);
    if (!entry) return;
    if (entry.category === 'api' || entry.category === 'cloud' || entry.category === 'remote') {
      updateVoice({
        sttProvider: 'openai-compatible',
        sttEngineId: entry.id,
        sttApiKey: resolveEntryApiKey(entry),
        sttBaseUrl: entry.baseUrl,
        sttModel: entry.defaultModel || entry.models[0],
        sttLocalUrl: undefined,
        sttLocalModelPath: undefined,
      });
    } else {
      // ⭐ 本地模型：写规则只有一份（applyLocalSttEntry）。
      applyLocalSttEntry(entry);
    }
  };

  /**
   * ⭐ v1.0.37 / plan 150 F5 —— 「下载并准备」本地语音模型。
   *
   * 流程（一步到位，借鉴 DeepSeek 的「点下载就直接装好并启用」）：
   *   ① sidecar 找 FunASR 运行时 + 从 ModelScope 拉 SenseVoice/标点/VAD + 落桥接脚本；
   *   ② 注册成模型条目（**稳定 id** ⇒ 重复点不会多出一条）；
   *   ③ 启动它（走 `aigc_start_model`，端口由 sidecar 分配并注入 `${PORT}`）；
   *   ④ 选为当前 STT 方案。
   */
  const handleInstallSttModel = async () => {
    if (installing) return;
    setInstalling(true);
    setInstallMessage(null);
    try {
      const result = await installSttModel();
      setInstallMessage(result.message);
      if (!result.ok) return;

      const entry = buildSenseVoiceEntry(result);
      // ⭐ 落盘走**既有**机制（`modelSlice` 的 add/update + persistModels），
      //   不新造一条持久化路径。
      if (modelEntries.some((e) => e.id === entry.id)) {
        dispatch(updateModel(entry));
      } else {
        dispatch(addModel(entry));
      }
      dispatch(persistModels());

      const pkg = toModelPackage(entry);
      if (pkg) dispatch(launchModel(pkg));

      applyLocalSttEntry(entry);
    } catch (err) {
      setInstallMessage(
        `本地语音模型准备失败：${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      setInstalling(false);
    }
  };

  const handleTtsModelChange = (value: string) => {
    if (value === 'web-speech-api') {
      updateVoice({
        ttsProvider: 'web-speech-api',
        ttsEngineId: undefined,
        ttsApiKey: undefined,
        ttsBaseUrl: undefined,
        ttsModel: undefined,
        ttsVoice: undefined,
      });
      return;
    }
    if (value === 'edge-tts') {
      updateVoice({
        ttsProvider: 'edge-tts',
        ttsEngineId: undefined,
        ttsApiKey: undefined,
        ttsBaseUrl: undefined,
        ttsModel: undefined,
        ttsVoice: 'zh-CN-XiaoxiaoNeural',
      });
      return;
    }
    const entry = modelEntries.find((e) => e.id === value);
    if (!entry) return;
    if (entry.category === 'api' || entry.category === 'cloud' || entry.category === 'remote') {
      updateVoice({
        ttsProvider: 'openai-compatible',
        ttsEngineId: entry.id,
        ttsApiKey: resolveEntryApiKey(entry),
        ttsBaseUrl: entry.baseUrl,
        ttsModel: entry.defaultModel || entry.models[0],
        ttsVoice: undefined,
      });
    } else {
      // Local model: use aigc-local provider with the service URL
      updateVoice({
        ttsProvider: 'aigc-local',
        ttsEngineId: entry.id,
        ttsBaseUrl: entry.localUrl,
        ttsApiKey: undefined,
        ttsModel: undefined,
        ttsVoice: undefined,
      });
    }
  };

  // ⭐ v1.0.34 / plan 097 —— 识别方案**由共享 hook 统一产出**。
  //
  // 修复前这里直接拿 `voice.sttProvider` 拼选项 ⇒ 「配置成什么就用什么」，
  // 本地服务没起时**没有任何退路**（用户 2026-11-06 报的那条）。
  // 现在 `sttOptions.provider` 是**实际生效**的方案，且带 `fallbacks`
  // （本地服务没起 ⇒ 运行时自动改用浏览器默认语音识别）。
  const { sttOptions, sttPlan } = useResolvedVoiceConfig(
    null,
    voice as Record<string, unknown> | undefined,
    aigcInstances,
    modelEntries,
    aigcPackages,
  );

  // ⭐ v1.0.37 / plan 151 —— 本地服务的**真实状态** + 启停。
  //
  // 为什么必须单独一份状态：用户截图里那两句话是互相矛盾的 ——
  // 列表说「当前使用中」，下面说「实际生效：浏览器语音识别」。
  // 根因是徽标只看**配置**（sttEngineId），而实际生效看的是**服务有没有跑**。
  // ⇒ 这里把「跑没跑」变成显式状态，徽标和提示都用它。
  const localStt = useLocalSttService();

  // ⭐ 已装没装（决定按钮是「下载并准备」还是「重新下载并修复」）。
  const senseVoiceInstalled = useMemo(
    () => modelEntries.some((e) => e.id === SENSEVOICE_ENTRY_ID),
    [modelEntries],
  );

  /**
   * 这个本地引擎是不是**真的在跑**（有端口 + 状态正常）。
   *
   * ⭐ 判据与 `services/stt-endpoint.ts` 的 `isUsableInstance` 同源 ⇒
   *   界面显示的「运行中」与运行时真正会连的那个端口**是同一份判断**。
   */
  const isEntryRunning = (id: string): boolean => {
    const inst = aigcInstances.find((i) => i.id === id);
    if (!inst) return false;
    if (!inst.port || !(inst.port > 0)) return false;
    return inst.status !== 'stopped' && inst.status !== 'error' && inst.status !== 'stopping';
  };

  /**
   * 启动某个本地引擎（并把它选为当前识别方案）。
   *
   * ⭐ 手动启动 ⇒ 把 `sttLocalAutoStart` 打开 ⇒ 下次开应用它也会自动起来。
   */
  const startLocalEntry = (id: string) => {
    const entry = modelEntries.find((e) => e.id === id);
    if (!entry) return;
    const pkg = toModelPackage(entry);
    if (!pkg) return;
    dispatch(launchModel(pkg));
    if (entry.category === 'local') {
      applyLocalSttEntry(entry);
      updateVoice({ sttLocalAutoStart: true });
    }
  };

  /**
   * 停止某个本地引擎（**真停进程**）。
   *
   * ⭐ 同时把 `sttLocalAutoStart` 关掉 ⇒ 用户主动停了之后，
   *   应用重启不会又把它悄悄拉起来（用户 2026-11-26：「要考虑下次关闭或回收」）。
   */
  const stopLocalEntry = (id: string) => {
    dispatch(killModel(id));
    updateVoice({ sttLocalAutoStart: false });
  };

  /**
   * ⭐ 「当前实际生效」要能回答用户那个问题（2026-11-26）：
   * 「到底是哪一个可以用？」⇒ 光写 provider 名不够，要写**具体哪个模型**。
   */
  const activeLabel = useMemo(() => {
    if (!sttPlan.active) return '（无可用方案）';
    const activeEntry =
      sttPlan.active.provider === 'funasr-local' ||
      sttPlan.active.provider === 'openai-compatible'
        ? modelEntries.find((e) => e.id === voice?.sttEngineId)
        : null;
    if (activeEntry) {
      return `${activeEntry.name}${activeEntry.version ? ` v${activeEntry.version}` : ''}`;
    }
    return sttPlan.active.label || sttProviderLabel(sttPlan.active.provider);
  }, [sttPlan.active, modelEntries, voice?.sttEngineId]);

  const stt = useSTT(sttOptions);

  const tts = useTTS({
    provider: voice?.ttsProvider || 'edge-tts',
    apiKey: voice?.ttsApiKey,
    baseUrl: voice?.ttsBaseUrl,
    model: voice?.ttsModel,
    voice: voice?.ttsVoice,
    speed: voice?.ttsSpeed,
    pitch: voice?.ttsPitch,
  });

  if (!voice) return null;

  // ⭐ v1.0.34 / plan 097：判「浏览器默认能不能用」看的是**实际生效**的方案，
  //   不是配置值（配置可能已经降级到浏览器默认了）。
  const webSpeechNotSupported =
    sttPlan.active?.provider === 'web-speech-api' && !isWebSpeechSupported();

  const getSTTStatusText = () => {
    if (stt.isProcessing) return t('settings.voice.recognizing') || '识别中...';
    if (stt.isRecording) return t('settings.voice.recording') || '录音中...';
    if (stt.isVADListening) return t('settings.voice.waitingForVoice') || '等待语音...';
    if (stt.isListening && voice.sttProvider === 'web-speech-api') return t('settings.voice.listening') || '监听中...';
    return '';
  };

  return (
    <div className="space-y-6">
      {/* ⭐ plan 197 §18.2.2 ④ / §25 —— 端侧全双工语音一键安装 + 云端备选通道。
          放在「语音识别」设置页顶部（用户批注：这属于语音设置，不该混进模型管理）。
          ⭐ G12 守卫钉住 `<OmniVoiceInstallSection />` 原样出现。 */}
      <OmniVoiceInstallSection />

      {/* ⭐⭐ plan 197 §28（2026-12-26 用户真机批注「复杂 / 样式不统一 / 相同功能重复」）
          —— 页面重组为三段式：语音输入 → 语音输出 → 高级设置（折叠）。
          旧的「STT 模型 / 本地语音模型 / VAD / TTS 模型」四张平铺卡片合并成三块；
          STT 选择、本地服务管理、实际生效状态收进同一张卡（不再三处各说各话）。 */}

      {/* ① 语音输入：状态 → 方案 → 本地服务 → 试一试 */}
      <VoiceCard
        title="语音输入"
        hint="把你说的话转成文字。保持默认即可用；识别不准或没反应时，先看「当前生效」一行。"
      >
        <div className="space-y-4">
          {/* 当前实际生效（⭐ 唯一一处说「现在用的是什么」，与运行时同一份判断）。
              用户 2026-11-06/11-26 报的困惑（配置选了 A、实际用 B）都归这一行回答。 */}
          <div
            className="flex items-center gap-2 bg-claude-surfaceInset rounded-lg px-3 py-2 text-sm"
            data-testid="stt-status-row"
          >
            <span className="text-claude-textSecondary">当前生效</span>
            <span className="font-medium text-claude-text" data-testid="stt-active-label">
              {activeLabel}
            </span>
            {sttPlan.active?.provider === 'funasr-local' &&
              voice.sttEngineId &&
              isEntryRunning(voice.sttEngineId) && (
                <span className="ml-auto flex items-center gap-1.5 text-xs text-emerald-500">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                  服务运行中
                </span>
              )}
          </div>

          {/* 降级警告 + 一键修复（只有「配置 ≠ 实际」时才出现，不常驻占地方）。 */}
          {sttPlan.degradedReason && (
            <div className="bg-amber-400/10 text-amber-400 rounded-lg p-3 text-sm space-y-2">
              <div>
                ⚠️ 你配置的「{sttProviderLabel(sttPlan.configuredProvider || '')}」当前不可用：
                {sttPlan.degradedReason}。已自动改用上面的方式，语音输入仍可正常使用。
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {voice?.sttProvider === 'funasr-local' && voice?.sttEngineId && (
                  <button
                    type="button"
                    data-testid="stt-start-service"
                    onClick={() => startLocalEntry(voice.sttEngineId!)}
                    className="px-2 py-1 rounded border border-claude-border text-claude-text hover:text-claude-text text-xs"
                  >
                    启动本地语音服务
                  </button>
                )}
                {sttPlan.active?.provider !== 'web-speech-api' && (
                  <button
                    type="button"
                    onClick={() =>
                      updateVoice({
                        sttProvider: 'web-speech-api',
                        sttEngineId: undefined,
                        sttApiKey: undefined,
                        sttBaseUrl: undefined,
                        sttModel: undefined,
                        sttLocalUrl: undefined,
                        sttLocalModelPath: undefined,
                      })
                    }
                    className="px-2 py-1 rounded border border-claude-border text-claude-textSecondary hover:text-claude-text text-xs"
                  >
                    改用浏览器语音识别（零配置）
                  </button>
                )}
              </div>
            </div>
          )}

          {/* 识别方案 */}
          <div>
            <label className="block text-sm font-medium text-claude-text mb-1">识别方案</label>
            <select
              value={voice.sttProvider === 'web-speech-api' ? 'web-speech-api' : voice.sttEngineId || ''}
              onChange={(e) => handleSttModelChange(e.target.value)}
              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
            >
              <option value="web-speech-api">浏览器内置识别（零配置）</option>
              {sttEngines.filter((e) => e.category === 'api' || e.category === 'cloud' || e.category === 'remote').length > 0 && (
                <optgroup label="云端模型">
                  {sttEngines
                    .filter((e) => e.category === 'api' || e.category === 'cloud' || e.category === 'remote')
                    .map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.name} {entry.version ? `v${entry.version}` : ''}
                      </option>
                    ))}
                </optgroup>
              )}
              {sttEngines.filter((e) => e.category === 'local').length > 0 && (
                <optgroup label="本地模型（离线可用）">
                  {sttEngines
                    .filter((e) => e.category === 'local')
                    .map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.name} {entry.version ? `v${entry.version}` : ''}
                      </option>
                    ))}
                </optgroup>
              )}
            </select>
            {sttEngines.length === 0 && (
              <p className="text-xs text-claude-textSecondary mt-1">
                暂无可用模型，请先在「模型管理」中添加 STT 模型
              </p>
            )}
          </div>

          {/* Web Speech API 兼容性提示 */}
          {voice.sttProvider === 'web-speech-api' && (
            <div
              className={`text-sm ${webSpeechNotSupported ? 'text-amber-400 bg-amber-400/10 p-2 rounded' : 'text-claude-textSecondary'}`}
            >
              {webSpeechNotSupported
                ? `⚠️ ${getWebSpeechUnsupportedReason()}`
                : (t('settings.voice.webSpeechSupported') || '当前浏览器支持 Web Speech API')}
            </div>
          )}

          {/* 本地语音服务管理（⭐ plan 197 §28 —— 从独立卡片收进识别方案下面，
              embedded 模式去外框；启停 / 一键下载修复都还是这一份组件）。 */}
          <VoiceLocalModelsCard
            embedded
            engines={sttEngines}
            instances={aigcInstances}
            selectedEngineId={voice?.sttEngineId}
            localIsEffective={sttPlan.active?.provider === 'funasr-local'}
            senseVoiceInstalled={senseVoiceInstalled}
            installing={installing}
            installMessage={installMessage}
            onInstall={handleInstallSttModel}
            onToggle={(entry, running) => {
              if (running) stopLocalEntry(entry.id);
              else startLocalEntry(entry.id);
            }}
            errorMessage={aigcError}
          />

          {/* 试一试 */}
          <div className="pt-2 border-t border-claude-border">
            <div className="flex items-center gap-2 mb-2 flex-wrap">
              <button
                onClick={async () => {
                  if (stt.isListening) {
                    stt.stopListening();
                  } else {
                    await stt.startListening();
                  }
                }}
                disabled={stt.isProcessing}
                className={`px-3 py-1.5 rounded text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                  stt.isListening
                    ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30'
                    : 'bg-claude-accent/20 text-claude-accent hover:bg-claude-accent/30'
                }`}
              >
                {stt.isListening ? (t('settings.voice.stopRecording') || '停止录音') : (t('settings.voice.testRecording') || '🎤 测试录音')}
              </button>
              {getSTTStatusText() && (
                <span className="text-sm text-claude-accent">{getSTTStatusText()}</span>
              )}
            </div>

            {stt.isVADListening && !stt.isRecording && (
              <div className="flex items-center gap-2 mb-2">
                <div className="w-2 h-2 rounded-full bg-claude-accent animate-pulse" />
                <span className="text-xs text-claude-textSecondary">
                  {t('settings.voice.vadHint') || '等待语音输入...'}
                </span>
              </div>
            )}

            {stt.isRecording && (
              <div className="flex items-center gap-2 mb-2">
                <div className="w-2 h-2 rounded-full bg-red-400 animate-pulse" />
                <span className="text-xs text-red-400">{t('settings.voice.recordingIndicator') || '正在录音...'}</span>
              </div>
            )}

            {stt.interimTranscript && (
              <div className="text-sm text-claude-textSecondary italic">{stt.interimTranscript}</div>
            )}
            {stt.transcript && (
              <div className="text-sm text-claude-text bg-claude-surfaceInset p-2 rounded">
                {stt.transcript}
              </div>
            )}
            {stt.error && (
              <div className="text-sm text-red-400 bg-red-400/10 p-2 rounded">
                {stt.error}
              </div>
            )}
          </div>
        </div>
      </VoiceCard>

      {/* ② 语音输出 */}
      <VoiceCard
        title="语音输出"
        hint="把 AI 的回复朗读出来。不需要朗读时，把「Agent 回复时自动播放语音」关掉即可。"
      >
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-claude-text mb-1">朗读方案</label>
            <select
              value={
                voice.ttsProvider === 'web-speech-api'
                  ? 'web-speech-api'
                  : voice.ttsProvider === 'edge-tts'
                    ? 'edge-tts'
                    : voice.ttsEngineId || ''
              }
              onChange={(e) => handleTtsModelChange(e.target.value)}
              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
            >
              <option value="web-speech-api">浏览器内置朗读（零配置）</option>
              <option value="edge-tts">Edge 朗读（免费在线，音色更自然）</option>
              {ttsEngines.filter((e) => e.category === 'api' || e.category === 'cloud' || e.category === 'remote').length > 0 && (
                <optgroup label="云端模型">
                  {ttsEngines
                    .filter((e) => e.category === 'api' || e.category === 'cloud' || e.category === 'remote')
                    .map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.name} {entry.version ? `v${entry.version}` : ''}
                      </option>
                    ))}
                </optgroup>
              )}
              {ttsEngines.filter((e) => e.category === 'local').length > 0 && (
                <optgroup label="本地模型（离线可用）">
                  {ttsEngines
                    .filter((e) => e.category === 'local')
                    .map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.name} {entry.version ? `v${entry.version}` : ''}
                      </option>
                    ))}
                </optgroup>
              )}
            </select>
            {ttsEngines.length === 0 && (
              <p className="text-xs text-claude-textSecondary mt-1">
                暂无可用模型，请先在「模型管理」中添加 TTS 模型
              </p>
            )}
          </div>

          {voice.ttsProvider === 'web-speech-api' && (
            <div className="text-sm text-claude-textSecondary">
              {isWebSpeechSynthesisSupported()
                ? (t('settings.voice.ttsSupported', { count: 0 }) || '当前浏览器支持 Web Speech API')
                : (t('settings.voice.ttsNotSupported') || '当前浏览器不支持 Web Speech API')}
            </div>
          )}
          {voice.ttsProvider === 'edge-tts' && (
            <div className="text-sm text-claude-textSecondary">
              {t('settings.voice.edgeTtsHint') || '使用 Microsoft Edge 免费在线语音合成，无需 API Key'}
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-claude-text mb-1">
              语速 ({voice.ttsSpeed || 1.0}x)
            </label>
            <input
              type="range"
              min="0.5"
              max="2.0"
              step="0.1"
              value={voice.ttsSpeed || 1.0}
              onChange={(e) => updateVoice({ ttsSpeed: parseFloat(e.target.value) })}
              className="w-full"
            />
          </div>

          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="voice-auto-tts"
              checked={voice.autoTTS}
              onChange={(e) => updateVoice({ autoTTS: e.target.checked })}
              className="rounded border-claude-border"
            />
            <label htmlFor="voice-auto-tts" className="text-sm text-claude-text cursor-pointer">
              {t('settings.voice.autoTTS') || 'Agent 回复时自动播放语音'}
            </label>
          </div>

          {/* 试一试 */}
          <div className="pt-2 border-t border-claude-border">
            <div className="flex gap-2 mb-2">
              <input
                type="text"
                value={testText}
                onChange={(e) => setTestText(e.target.value)}
                placeholder={t('settings.voice.testTextPlaceholder') || '输入测试文本...'}
                className="flex-1 px-3 py-1.5 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
              />
              <button
                onClick={() => tts.speak(testText)}
                disabled={tts.isSpeaking}
                className="px-3 py-1.5 bg-claude-accent/20 text-claude-accent rounded text-sm font-medium hover:bg-claude-accent/30 disabled:opacity-50"
              >
                {tts.isSpeaking ? (t('settings.voice.playing') || '播放中...') : (t('settings.voice.test') || '测试')}
              </button>
              {tts.isSpeaking && (
                <button
                  onClick={tts.stop}
                  className="px-3 py-1.5 bg-red-500/20 text-red-400 rounded text-sm font-medium hover:bg-red-500/30"
                >
                  {t('settings.voice.stop') || '停止'}
                </button>
              )}
            </div>
            {tts.error && <div className="text-sm text-red-400">{tts.error}</div>}
          </div>
        </div>
      </VoiceCard>

      {/* ③ 高级设置（默认折叠 —— plan 197 §28：普通用户不需要动这些）。 */}
      <VoiceCard
        title="高级设置"
        hint="以下选项默认已配好；仅当识别不准、出字太快/太慢、或需要唤醒词时才需要调整。"
        collapsible
        defaultOpen={false}
      >
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-claude-text mb-1">
              {t('settings.voice.language') || '识别语言'}
            </label>
            <input
              type="text"
              value={voice.sttLanguage || 'zh-CN'}
              onChange={(e) => updateVoice({ sttLanguage: e.target.value })}
              placeholder="zh-CN, en-US, ja-JP..."
              className="w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm"
            />
            <p className="text-xs text-claude-textSecondary mt-1">
              中文保持默认 zh-CN 即可；英语 en-US、日语 ja-JP 等。
            </p>
          </div>

          {/* 唤醒词（⭐ 默认关闭，见 plan 152 的常驻麦克风事故）。 */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-sm font-medium text-claude-text">
                {t('settings.voice.wakeWord') || '唤醒词'}
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="enable-wake-word"
                  checked={voice.enableWakeWord === true}
                  onChange={(e) => updateVoice({ enableWakeWord: e.target.checked })}
                  className="rounded border-claude-border"
                />
                <label htmlFor="enable-wake-word" className="text-sm text-claude-text cursor-pointer">
                  {t('settings.voice.enableWakeWord') || '启用唤醒词监听'}
                </label>
              </div>
            </div>
            <input
              type="text"
              value={voice.wakeWord || ''}
              onChange={(e) => updateVoice({ wakeWord: e.target.value.trim() })}
              placeholder={t('settings.voice.wakeWordPlaceholder') || '例如：你好小助手'}
              disabled={voice.enableWakeWord !== true}
              className={`w-full px-3 py-2 bg-claude-surfaceInset border border-claude-border rounded-lg text-sm ${
                voice.enableWakeWord !== true ? 'opacity-50 cursor-not-allowed' : ''
              }`}
            />
            <p className="text-xs text-claude-textSecondary mt-1">
              {voice.enableWakeWord !== true
                ? (t('settings.voice.wakeWordDisabledHint') || '唤醒词监听已关闭（默认关闭），只能通过麦克风按钮手动开启语音。')
                : (t('settings.voice.wakeWordHint') || '说出唤醒词后，系统开始聆听您的语音指令。需要已安装唤醒词模型，否则不会打开麦克风。')}
            </p>
          </div>

          {/* VAD 两个滑块（embedded 模式收进本卡）。 */}
          <VoiceVadSection
            embedded
            vadThreshold={voice.vadThreshold}
            segmentSilenceMs={voice.sttSegmentSilenceMs ?? 1500}
            updateVoice={updateVoice}
            t={t as any}
          />
        </div>
      </VoiceCard>
    </div>
  );
};
