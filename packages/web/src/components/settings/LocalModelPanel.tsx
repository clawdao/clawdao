import React, { useEffect, useState } from 'react';
import { useAppDispatch, useAppSelector } from '../../store/hooks';
import {
  fetchModelPackages,
  launchModel,
  killModel,
  refreshModelStatus,
  fetchModelLogs,
} from '../../store/aigcSlice';
import { getLevelColor, getLevelName } from '@clawdao/shared-utils';
import type { PinoLogLine } from '@clawdao/shared-utils';
import type { ModelPackage } from '../../services/aigc';

export const LocalModelPanel: React.FC = () => {
  const dispatch = useAppDispatch();
  const { packages, instances, logs, loading } = useAppSelector((state) => state.aigc);
  const [selectedModel, setSelectedModel] = useState<string | null>(null);
  const [logLines, setLogLines] = useState(50);

  useEffect(() => {
    dispatch(fetchModelPackages());
  }, [dispatch]);

  const handleStart = (pkg: ModelPackage) => {
    dispatch(launchModel(pkg));
  };

  const handleStop = (id: string) => {
    dispatch(killModel(id));
  };

  const handleRefresh = (id: string) => {
    dispatch(refreshModelStatus(id));
  };

  const handleViewLogs = (id: string) => {
    setSelectedModel(id);
    dispatch(fetchModelLogs({ id, lines: logLines }));
  };

  const modelLogs: PinoLogLine[] = selectedModel ? logs[selectedModel] || [] : [];

  return (
    <div className="p-4 space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-semibold text-gray-900">本地模型</h2>
        <button
          onClick={() => dispatch(fetchModelPackages())}
          className="px-3 py-1.5 text-sm bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-50"
          disabled={loading}
        >
          {loading ? '扫描中...' : '重新扫描'}
        </button>
      </div>

      {/* Model List */}
      <div className="space-y-3">
        {packages.length === 0 && !loading && (
          <p className="text-gray-500 text-sm">未找到本地模型。请将模型包放入 models/ 目录。</p>
        )}

        {packages.map((pkg) => {
          const instance = instances.find((i) => i.id === pkg.id);
          const isRunning = instance?.status === 'running' || instance?.status === 'starting';

          return (
            <div
              key={pkg.id}
              className="border rounded-lg p-4 bg-white shadow-sm hover:shadow-md transition-shadow"
            >
              <div className="flex items-start justify-between">
                <div className="flex-1">
                  <h3 className="font-medium text-gray-900">{pkg.title || pkg.name}</h3>
                  <p className="text-sm text-gray-500 mt-1">{pkg.description}</p>
                  <div className="flex items-center gap-2 mt-2 text-xs text-gray-400">
                    <span>v{pkg.version}</span>
                    <span>•</span>
                    <span>{pkg.functions.join(', ') || '无功能声明'}</span>
                    {instance?.port && (
                      <>
                        <span>•</span>
                        <span>端口: {instance.port}</span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 ml-4">
                  <span
                    className={`px-2 py-0.5 rounded text-xs font-medium ${
                      instance?.status === 'running'
                        ? 'bg-green-100 text-green-700'
                        : instance?.status === 'starting'
                        ? 'bg-yellow-100 text-yellow-700'
                        : instance?.status === 'error'
                        ? 'bg-red-100 text-red-700'
                        : 'bg-gray-100 text-gray-600'
                    }`}
                  >
                    {instance?.status || 'idle'}
                  </span>

                  {isRunning ? (
                    <>
                      <button
                        onClick={() => handleRefresh(pkg.id)}
                        className="px-3 py-1.5 text-sm bg-gray-100 text-gray-700 rounded hover:bg-gray-200"
                      >
                        刷新
                      </button>
                      <button
                        onClick={() => handleStop(pkg.id)}
                        className="px-3 py-1.5 text-sm bg-red-600 text-white rounded hover:bg-red-700"
                      >
                        停止
                      </button>
                    </>
                  ) : (
                    <button
                      onClick={() => handleStart(pkg)}
                      className="px-3 py-1.5 text-sm bg-blue-600 text-white rounded hover:bg-blue-700"
                    >
                      启动
                    </button>
                  )}

                  <button
                    onClick={() => handleViewLogs(pkg.id)}
                    className="px-3 py-1.5 text-sm bg-gray-100 text-gray-700 rounded hover:bg-gray-200"
                  >
                    日志
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Log Viewer */}
      {selectedModel && (
        <div className="border rounded-lg p-4 bg-gray-50">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-medium text-gray-900">
              日志: {packages.find((p) => p.id === selectedModel)?.name}
            </h3>
            <div className="flex items-center gap-2">
              <select
                value={logLines}
                onChange={(e) => {
                  setLogLines(Number(e.target.value));
                  dispatch(fetchModelLogs({ id: selectedModel, lines: Number(e.target.value) }));
                }}
                className="text-sm border rounded px-2 py-1"
              >
                <option value={50}>最近 50 行</option>
                <option value={100}>最近 100 行</option>
                <option value={200}>最近 200 行</option>
                <option value={500}>最近 500 行</option>
              </select>
              <button
                onClick={() => dispatch(fetchModelLogs({ id: selectedModel, lines: logLines }))}
                className="px-3 py-1 text-sm bg-gray-200 rounded hover:bg-gray-300"
              >
                刷新
              </button>
              <button
                onClick={() => setSelectedModel(null)}
                className="text-gray-400 hover:text-gray-600"
              >
                ✕
              </button>
            </div>
          </div>

          <div className="bg-black rounded p-3 font-mono text-xs overflow-auto max-h-96 space-y-1">
            {modelLogs.length === 0 ? (
              <p className="text-gray-500">暂无日志</p>
            ) : (
              modelLogs.map((log, idx) => (
                <div key={idx} className="flex gap-2">
                  <span
                    className="font-bold shrink-0"
                    style={{ color: getLevelColor(log.level) }}
                  >
                    {getLevelName(log.level)}
                  </span>
                  <span className="text-gray-400 shrink-0">
                    {new Date(log.time).toLocaleTimeString()}
                  </span>
                  <span className="text-gray-300 break-all">{log.msg}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default LocalModelPanel;
