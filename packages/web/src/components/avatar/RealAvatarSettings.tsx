/**
 * RealAvatarSettings
 * Settings panel for managing Duix real avatar service.
 */

import React, { useEffect, useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import type { RootState, AppDispatch } from '../../store';
import { fetchPrerequisites, setServiceStatus } from '../../store/realAvatarSlice';
import {
  startRealAvatarService,
  stopRealAvatarService,
} from '../../services/realAvatarService';

export const RealAvatarSettings: React.FC = () => {
  const dispatch = useDispatch<AppDispatch>();
  const { prerequisites, serviceStatus } = useSelector(
    (state: RootState) => state.realAvatar
  );
  const [actionLoading, setActionLoading] = useState(false);

  useEffect(() => {
    dispatch(fetchPrerequisites());
  }, [dispatch]);

  const handleStart = async () => {
    setActionLoading(true);
    try {
      const status = await startRealAvatarService();
      dispatch(setServiceStatus(status.state === 'running' ? 'ready' : 'error'));
    } catch (e) {
      dispatch(setServiceStatus('error'));
    } finally {
      setActionLoading(false);
    }
  };

  const handleStop = async () => {
    setActionLoading(true);
    try {
      await stopRealAvatarService();
      dispatch(setServiceStatus('not_ready'));
    } catch {
      dispatch(setServiceStatus('error'));
    } finally {
      setActionLoading(false);
    }
  };

  const handleRefresh = () => {
    dispatch(fetchPrerequisites());
  };

  const dockerOk = !!(prerequisites?.dockerInstalled && prerequisites?.dockerRunning);
  const gpuOk = !!prerequisites?.nvidiaGpuAvailable;
  const serviceOk = !!prerequisites?.duixServiceRunning;

  return (
    <div className="space-y-6 max-w-xl">
      <div>
        <h3 className="text-base font-medium text-claude-text">🎭 真人形象服务</h3>
        <p className="text-xs text-claude-textSecondary mt-1">
          管理 Duix-Avatar 本地 Docker 服务，用于真人形象训练和视频合成
        </p>
      </div>

      {/* Prerequisites */}
      <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-medium text-claude-text">环境检测</h4>
          <button
            onClick={handleRefresh}
            className="text-xs text-claude-accent hover:underline"
          >
            刷新
          </button>
        </div>

        <PrereqItem
          label="Docker"
          status={dockerOk}
          detail={
            prerequisites?.dockerInstalled
              ? prerequisites.dockerRunning
                ? '运行中'
                : '已安装但未运行'
              : '未安装'
          }
        />
        <PrereqItem
          label="NVIDIA GPU"
          status={gpuOk}
          detail={
            prerequisites?.nvidiaDriverInstalled
              ? prerequisites.nvidiaGpuAvailable
                ? '可用'
                : '驱动已安装但 GPU 不可用'
              : '驱动未安装'
          }
        />
        <PrereqItem
          label="Duix 服务"
          status={serviceOk}
          detail={serviceOk ? '运行中' : '未运行'}
        />

        {!prerequisites?.allReady && (
          <div className="p-3 rounded-lg bg-amber-500/10 text-amber-400 text-xs">
            ⚠️ 环境未完全就绪，真人形象功能不可用。
            {!dockerOk && ' 请安装并启动 Docker。'}
            {!gpuOk && ' 请确保 NVIDIA GPU 驱动已安装。'}
            {!serviceOk && dockerOk && gpuOk && ' 请启动 Duix-Avatar 服务。'}
          </div>
        )}
      </div>

      {/* Service controls */}
      <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
        <h4 className="text-sm font-medium text-claude-text">服务管理</h4>

        <div className="flex items-center gap-3">
          <div
            className={`w-2.5 h-2.5 rounded-full ${
              serviceStatus === 'ready'
                ? 'bg-green-500'
                : serviceStatus === 'error'
                ? 'bg-red-500'
                : serviceStatus === 'checking'
                ? 'bg-amber-400 animate-pulse'
                : 'bg-gray-400'
            }`}
          />
          <span className="text-sm text-claude-text">
            {serviceStatus === 'ready'
              ? '服务运行中'
              : serviceStatus === 'error'
              ? '服务异常'
              : serviceStatus === 'checking'
              ? '检测中...'
              : '服务未启动'}
          </span>
        </div>

        <div className="flex gap-2">
          <button
            onClick={handleStart}
            disabled={actionLoading || serviceStatus === 'ready'}
            className="px-4 py-2 bg-claude-accent text-white rounded-lg text-sm font-medium hover:bg-claude-accentHover transition-colors disabled:opacity-50"
          >
            {actionLoading ? '处理中...' : '启动服务'}
          </button>
          <button
            onClick={handleStop}
            disabled={actionLoading || serviceStatus !== 'ready'}
            className="px-4 py-2 bg-claude-surfaceInset text-claude-text rounded-lg text-sm hover:bg-claude-surfaceMuted transition-colors border border-claude-border disabled:opacity-50"
          >
            停止服务
          </button>
        </div>

        <p className="text-xs text-claude-textSecondary">
          💡 首次使用需要手动启动 Duix-Avatar Docker 容器。请参考官方文档配置 docker-compose.yml。
        </p>
      </div>

      {/* Model cache */}
      <div className="p-4 rounded-lg bg-claude-surface border border-claude-border space-y-3">
        <h4 className="text-sm font-medium text-claude-text">模型缓存</h4>
        <p className="text-xs text-claude-textSecondary">
          合成视频的缓存文件将保存在应用数据目录中。如遇到磁盘空间不足，可手动清理。
        </p>
        <button
          onClick={() => {
            // TODO: Implement cache cleanup
            alert('缓存清理功能开发中');
          }}
          className="px-4 py-2 bg-claude-surfaceInset text-claude-text rounded-lg text-sm hover:bg-claude-surfaceMuted transition-colors border border-claude-border"
        >
          清理缓存
        </button>
      </div>
    </div>
  );
};

const PrereqItem: React.FC<{
  label: string;
  status: boolean;
  detail: string;
}> = ({ label, status, detail }) => (
  <div className="flex items-center justify-between py-1">
    <div className="flex items-center gap-2">
      <span
        className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] ${
          status ? 'bg-green-500/20 text-green-500' : 'bg-red-500/20 text-red-500'
        }`}
      >
        {status ? '✓' : '✗'}
      </span>
      <span className="text-sm text-claude-text">{label}</span>
    </div>
    <span className="text-xs text-claude-textSecondary">{detail}</span>
  </div>
);
