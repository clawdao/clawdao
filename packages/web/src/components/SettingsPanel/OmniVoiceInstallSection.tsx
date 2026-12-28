/**
 * components/SettingsPanel/OmniVoiceInstallSection.tsx —— plan 197 §18.2.2 ④ / §25
 *
 * 「设置 › 语音识别」页顶部的**实时语音对话**卡片（用户批注：这部分属于语音设置，
 * 不该混进模型管理；语音入口点「去语音识别下载」跳过来即可见）：
 *
 * - 主路径：本地 MiniCPM-o 4.5 一键下载（门禁 / 体积 / 流式进度 / 取消 / 校验）；
 * - 备选路径：ModelBest 云端实时 API，免下载 8.3 GB，**直接给出申请 API Key 的网址与步骤**。
 */

import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '../../services/tauri';
import type { OmniGateDecision } from '@clawdao/clawdao/shared/model-hardware-gate';
import { evaluateOmniGateFromProbe, type HardwareProbe } from '../../services/voice/omniHardwareGate';
import { OMNI_CLOUD_CONFIG_EVENT } from '../../services/voice/omniProtocol';

interface DownloadStatus {
  downloading: boolean;
  installed: boolean;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  currentFile: string | null;
  completedFiles: number;
  totalFiles: number;
  error: string | null;
}

interface ProgressPayload {
  file: string;
  fileIndex: number;
  filesTotal: number;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
}

function gb(bytes: number): string {
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function OmniVoiceInstallSection(): React.ReactElement {
  const [gate, setGate] = React.useState<OmniGateDecision | null>(null);
  const [status, setStatus] = React.useState<DownloadStatus | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [runtimeReady, setRuntimeReady] = React.useState<boolean | null>(null);
  const [cloudEnabled, setCloudEnabled] = React.useState(false);
  const [cloudKey, setCloudKey] = React.useState('');

  const refresh = React.useCallback(async () => {
    try {
      const [hw, dl, voice, cloud] = await Promise.all([
        invoke<HardwareProbe>('omni_hardware_probe'),
        invoke<DownloadStatus>('omni_download_status'),
        invoke<{ available: boolean }>('omni_voice_probe'),
        invoke<{ enabled: boolean; apiKey: string }>('omni_cloud_config_get'),
      ]);
      setGate(evaluateOmniGateFromProbe(hw));
      setStatus(dl);
      setRuntimeReady(voice.available);
      setCloudEnabled(cloud.enabled);
      setCloudKey(cloud.apiKey);
    } catch (e) {
      setError(`无法探测端侧语音安装状态：${String(e)}`);
    }
  }, []);

  React.useEffect(() => {
    void refresh();
    let alive = true;
    const unsubs: Array<() => void> = [];
    const attach = async () => {
      unsubs.push(
        await listen<ProgressPayload>('omni-download://progress', (ev) => {
          if (!alive) return;
          const p = ev.payload;
          setStatus((prev) => ({
            downloading: true,
            installed: prev?.installed ?? false,
            downloadedBytes: p.downloadedBytes,
            totalBytes: p.totalBytes,
            percent: p.percent,
            currentFile: p.file,
            completedFiles: p.fileIndex,
            totalFiles: p.filesTotal,
            error: null,
          }));
        }),
        await listen<string>('omni-download://done', () => {
          if (alive) void refresh();
        }),
        await listen<string>('omni-download://error', (ev) => {
          if (!alive) return;
          setError(String(ev.payload));
          void refresh();
        }),
      );
    };
    void attach();
    return () => {
      alive = false;
      unsubs.forEach((u) => u());
    };
  }, [refresh]);

  const startDownload = async () => {
    setError(null);
    try {
      await invoke('omni_download_start');
      await refresh();
    } catch (e) {
      setError(String(e));
    }
  };

  const cancelDownload = async () => {
    try {
      await invoke('omni_download_cancel');
      await refresh();
    } catch (e) {
      setError(String(e));
    }
  };

  const installed = status?.installed ?? false;
  const downloading = status?.downloading ?? false;

  return (
    <section
      data-testid="omni-voice-install"
      className="rounded-lg border border-claude-border bg-claude-surface p-4 space-y-2"
    >
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-medium text-claude-text">端侧全双工语音 · MiniCPM-o 4.5</h3>
          <p className="text-xs text-claude-textSecondary">
            本地实时听 / 说 / 打断，无需云端；模型套件约 8.3 GB（Q4_K_M 全套 + Audio / TTS / Token2Wav / Vision）
          </p>
        </div>
        <span
          data-testid="omni-voice-install-state"
          className="text-xs px-2 py-0.5 rounded-full bg-claude-surfaceInset text-claude-textSecondary"
        >
          {installed ? (runtimeReady ? '已就绪' : '模型已装 · 缺运行时') : downloading ? '下载中' : '未安装'}
        </span>
      </div>

      {gate && !gate.allowed ? (
        <p className="text-xs text-amber-600" data-testid="omni-voice-gate-reason">
          {gate.reason}
        </p>
      ) : null}

      {error ? (
        <p className="text-xs text-red-500" role="alert">
          {error}
        </p>
      ) : null}

      {gate?.allowed && !installed && !downloading ? (
        <div className="flex items-center gap-3">
          <button
            type="button"
            data-testid="omni-voice-download"
            onClick={() => void startDownload()}
            className="px-3 py-1.5 text-xs bg-claude-accent text-white rounded hover:opacity-90"
          >
            一键下载并自动校验（约 {gb(status?.totalBytes ?? 8_306_742_400)}）
          </button>
          <span className="text-xs text-claude-textSecondary">
            需要至少 {gate.requiredDiskGb} GB 可用磁盘；支持断点续传与 sha256 校验
          </span>
        </div>
      ) : null}

      {downloading && status ? (
        <div className="space-y-1.5" data-testid="omni-voice-progress">
          <div className="flex items-center justify-between text-xs text-claude-textSecondary">
            <span className="truncate">
              {status.currentFile}（{status.completedFiles + 1}/{status.totalFiles}）
            </span>
            <span>{status.percent.toFixed(1)}% · {gb(status.downloadedBytes)} / {gb(status.totalBytes)}</span>
          </div>
          <div className="h-1.5 rounded-full bg-claude-surfaceInset overflow-hidden">
            <div
              className="h-full bg-claude-accent transition-all"
              style={{ width: `${Math.min(100, status.percent)}%` }}
            />
          </div>
          <button
            type="button"
            onClick={() => void cancelDownload()}
            className="text-xs text-claude-textSecondary hover:text-claude-text underline"
          >
            取消下载（保留已下载分片）
          </button>
        </div>
      ) : null}

      {installed && !runtimeReady ? (
        <p className="text-xs text-claude-textSecondary" data-testid="omni-voice-runtime-missing">
          模型已安装完整，但缺少 <code>llama-omni-server</code> 运行时；应用会自动扫描常见位置
          （<code>~/ClawDao/runtimes/omni</code>、<code>~/llama.cpp-omni</code>、Comni.app），
          也可将环境变量 <code>CLAWDAO_OMNI_SERVER</code> 指向已编译的运行时，就绪后语音对话会自动启用。
        </p>
      ) : null}

      {/* ⭐ plan 197 §23 / §25 —— 云端备选通道（默认关闭；给出申请网址与步骤）。
          用户批注「没有网址，去哪里申请 apikey?」⇒ 直接放外链 + 三步路径，不再折叠藏起来。 */}
      <div className="pt-3 border-t border-claude-border space-y-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-sm font-medium text-claude-text">
            备选：ModelBest 云端实时语音（免下载 {gb(status?.totalBytes ?? 8_306_742_400)}）
          </span>
          <span className="text-xs text-claude-textSecondary">
            {cloudEnabled && cloudKey.trim() ? '云端备选已启用' : '默认关闭 · 当前走本机'}
          </span>
        </div>
        <p className="text-xs text-claude-textSecondary">
          默认走本机 MiniCPM-o 4.5（零外发、不计费）。启用云端备选后，语音将发往 ModelBest 官方实时
          API（按量计费、需要 API Key），本机模型未安装或硬件不支持时也可使用。
        </p>
        <div className="bg-claude-surfaceInset rounded-md px-3 py-2 text-xs text-claude-textSecondary space-y-1">
          <a
            href="https://platform.modelbest.cn/"
            target="_blank"
            rel="noopener noreferrer"
            data-testid="omni-cloud-key-url"
            className="text-claude-accent hover:underline font-medium"
          >
            前往 ModelBest 开放平台获取 API Key ↗
          </a>
          <div>申请路径：登录控制台 → API Keys → 创建密钥并复制（新用户注册送 100 积分）；Key 只保存在本机配置，不上传。</div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <label className="flex items-center gap-1.5 text-xs text-claude-text">
            <input
              type="checkbox"
              data-testid="omni-cloud-enabled"
              checked={cloudEnabled}
              onChange={(e) => setCloudEnabled(e.target.checked)}
            />
            启用云端备选
          </label>
          <input
            type="password"
            data-testid="omni-cloud-api-key"
            value={cloudKey}
            onChange={(e) => setCloudKey(e.target.value)}
            placeholder="粘贴 ModelBest API Key（仅存本机配置）"
            className="flex-1 min-w-[220px] px-2 py-1.5 text-xs rounded border border-claude-border bg-claude-bg text-claude-text"
          />
          <button
            type="button"
            data-testid="omni-cloud-save"
            onClick={() => {
              void invoke('omni_cloud_config_set', {
                enabled: cloudEnabled && Boolean(cloudKey.trim()),
                apiKey: cloudKey.trim(),
              })
                .then(() => {
                  window.dispatchEvent(new Event(OMNI_CLOUD_CONFIG_EVENT));
                  return refresh();
                })
                .catch((e) => setError(String(e)));
            }}
            className="px-3 py-1.5 text-xs rounded bg-claude-accent text-white hover:opacity-90"
          >
            保存
          </button>
        </div>
        {cloudEnabled && !cloudKey.trim() ? (
          <p className="text-xs text-amber-600" data-testid="omni-cloud-key-missing">
            已勾选「启用云端备选」，但还没有填 API Key ⇒ 保存后仍会使用本机语音。
          </p>
        ) : null}
      </div>
    </section>
  );
}

export default OmniVoiceInstallSection;
