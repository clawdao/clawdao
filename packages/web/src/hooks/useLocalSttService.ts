/**
 * `hooks/useLocalSttService.ts` —— **本地语音识别服务的生命周期**（前端侧）。
 *
 * ## 为什么需要它（用户 2026-11-26 报）
 *
 * 现场截图：语音设置里选了「SenseVoiceSmall」，列表里还打着「本地 · 当前使用中」，
 * 但下面那行写着「当前实际生效：**浏览器语音识别**」+ 一条黄色警告
 * 「本地语音识别服务未启动（或本地模型未安装）」。
 *
 * ⇒ 用户看到的是**互相矛盾**的两句话，既不知道现在用的是谁，
 *   也不知道该怎么让它真的用上。
 *
 * ## 根因
 *
 * 本地 STT 服务是**进程**（sidecar 起的 python 桥接）。
 * 应用重启 ⇒ sidecar 重启 ⇒ 进程没了 ⇒ 实例表空了
 * ⇒ 前端 `resolveSttLocalUrl()` 拿不到端口 ⇒ 降级到浏览器默认。
 *
 * ⭐ 而**没有任何地方负责把它重新拉起来** —— 配置是持久化的，进程不是。
 *
 * ## 本模块负责三件事
 *
 * ① **看得见**：把「这个本地模型现在到底跑没跑」变成一个明确的状态
 *    （运行中 / 启动中 / 未运行 / 出错），而不是让人猜。
 * ② **拉得起来**：配置选了本地模型 ⇒ 应用启动时**自动拉起**（一次）。
 * ③ **收得干净**：用户切走 / 手动停 ⇒ 真停掉进程（sidecar 侧还有台账兜底）。
 */

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import type { AppDispatch, RootState } from '../store';
import { killModel, launchModel } from '../store/aigcSlice';
import { toModelPackage } from '../services/modelPackage';
import type { ModelEntry } from '../services/llm';
import type { ModelInstance } from '../services/aigc';

/** 本地服务的状态（给 UI 用）。 */
export type LocalSttStatus =
  /** 没有配置本地语音识别（或配的不是本地模型）。 */
  | 'not-configured'
  /** 配了，但条目找不到了（模型被删了）。 */
  | 'entry-missing'
  /** 进程在跑，服务可连。 */
  | 'running'
  /** 进程刚起，还没探活通。 */
  | 'starting'
  /** 起过了但已经停了 / 报错。 */
  | 'stopped'
  /** 正在启动（发起中，还没拿到实例）。 */
  | 'launching';

export interface LocalSttService {
  /** 配置里选中的本地 STT 条目。 */
  entry: ModelEntry | null;
  /** 它的运行实例（没有 ⇒ 没跑）。 */
  instance: ModelInstance | null;
  /** 当前状态。 */
  status: LocalSttStatus;
  /** 手动拉起。 */
  start: () => void;
  /** 手动停掉（真停进程）。 */
  stop: () => void;
}

/**
 * ⭐ **本次会话已经尝试过自动拉起的 engine id**。
 *
 * 为什么是**模块级**而不是组件级 ref：
 * 这个 hook 会被多个地方挂（App 主窗口、设置页、浮窗…）
 * ⇒ 组件级 ref 每个实例各记一份 ⇒ 会重复发起启动。
 * ⇒ 模块级 Set ⇒ 整个页面会话只自动拉起一次。
 */
const autoStartAttempted = new Set<string>();

/** 清空「已尝试自动拉起」记录（测试用）。 */
export function __resetLocalSttAutoStartForTests(): void {
  autoStartAttempted.clear();
}

/**
 * 本地 STT 服务的状态与操作。
 *
 * @param autoStart 配置选了本地模型时，**自动**把它拉起来（默认 true）。
 */
export function useLocalSttService(options: { autoStart?: boolean } = {}): LocalSttService {
  const { autoStart = true } = options;
  const dispatch = useDispatch<AppDispatch>();
  const voice = useSelector((state: RootState) => state.settings.settings?.voice) as
    | Record<string, unknown>
    | undefined;
  const entries = useSelector((state: RootState) => state.model.entries);
  const instances = useSelector((state: RootState) => state.aigc.instances);

  const provider = (voice?.sttProvider as string | undefined) ?? '';
  const engineId = (voice?.sttEngineId as string | undefined) ?? '';

  // ⭐ 用户可以显式关掉自动拉起（在设置里点「停止」⇒ 记一个标志）。
  //   不记的话 ⇒ 每次开应用都又把服务拉起来 ⇒ 用户「关了又自己起来了」。
  const autoStartEnabled = (voice?.sttLocalAutoStart as boolean | undefined) !== false;

  const entry = useMemo(
    () => (provider === 'funasr-local' && engineId
      ? entries.find((e) => e.id === engineId) ?? null
      : null),
    [provider, engineId, entries],
  );

  const instance = useMemo(
    () => (entry ? instances.find((i) => i.id === entry.id) ?? null : null),
    [entry, instances],
  );

  const status: LocalSttStatus = useMemo(() => {
    if (provider !== 'funasr-local' || !engineId) return 'not-configured';
    if (!entry) return 'entry-missing';
    if (!instance) return 'stopped';
    if (instance.status === 'error') return 'stopped';
    if (instance.port && instance.port > 0) {
      return instance.status === 'running' || instance.status === 'ready'
        ? 'running'
        : 'starting';
    }
    return 'starting';
  }, [provider, engineId, entry, instance]);

  const start = useCallback(() => {
    if (!entry) return;
    const pkg = toModelPackage(entry);
    if (!pkg) return;
    dispatch(launchModel(pkg));
  }, [dispatch, entry]);

  const stop = useCallback(() => {
    if (!entry) return;
    dispatch(killModel(entry.id));
  }, [dispatch, entry]);

  // ⭐ 自动拉起：配置选了本地模型、条目在、服务没跑 ⇒ 起一次。
  const launchingRef = useRef(false);
  useEffect(() => {
    if (!autoStart || !autoStartEnabled) return;
    if (provider !== 'funasr-local' || !engineId) return;
    if (!entry) return;                       // 条目还没加载出来 ⇒ 下次再试
    if (status === 'running' || status === 'starting') return;
    if (autoStartAttempted.has(engineId)) return;
    autoStartAttempted.add(engineId);
    launchingRef.current = true;
    start();
  }, [autoStart, autoStartEnabled, provider, engineId, entry, status, start]);

  return { entry, instance, status, start, stop };
}
