import React, { useState, useRef, useCallback, useEffect } from 'react';

export interface CameraInputProps {
  onStreamReady: (stream: MediaStream) => void;
  className?: string;
}

export const CameraInput: React.FC<CameraInputProps> = ({ onStreamReady, className = '' }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Enumerate available video input devices
  const enumerateCameras = useCallback(async () => {
    try {
      const allDevices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = allDevices.filter((d) => d.kind === 'videoinput');
      setDevices(videoInputs);
      if (videoInputs.length > 0 && !selectedDeviceId) {
        setSelectedDeviceId(videoInputs[0].deviceId);
      }
    } catch {
      // Non-fatal — enumeration may fail in restricted contexts
    }
  }, [selectedDeviceId]);

  useEffect(() => {
    enumerateCameras();
  }, [enumerateCameras]);

  // Listen for device changes
  useEffect(() => {
    const handleDeviceChange = () => {
      enumerateCameras();
    };
    navigator.mediaDevices.addEventListener('devicechange', handleDeviceChange);
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', handleDeviceChange);
    };
  }, [enumerateCameras]);

  // Start camera stream
  const startCamera = useCallback(async (deviceId?: string) => {
    setPermissionDenied(false);
    setError(null);

    // Stop previous stream if any
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }

    try {
      const constraints: MediaStreamConstraints = {
        video: deviceId
          ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
          : { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      };

      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      streamRef.current = stream;

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
      }

      onStreamReady(stream);
    } catch (err: any) {
      if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
        setPermissionDenied(true);
        setError('摄像头权限被拒绝。请在系统偏好设置中允许摄像头访问。');
      } else if (err?.name === 'NotFoundError') {
        setError('未检测到摄像头设备。');
      } else {
        setError(`摄像头启动失败: ${err?.message || '未知错误'}`);
      }
    }
  }, [onStreamReady]);

  // Start camera on mount and when device changes
  useEffect(() => {
    if (selectedDeviceId) {
      startCamera(selectedDeviceId);
    }
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [selectedDeviceId, startCamera]);

  const handleDeviceChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setSelectedDeviceId(e.target.value);
  };

  const handleRetry = () => {
    startCamera(selectedDeviceId);
  };

  return (
    <div className={`relative overflow-hidden rounded-lg bg-black ${className}`}>
      {/* Video preview (muted to avoid feedback) */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className="w-full h-full object-cover"
      />

      {/* Device selection dropdown */}
      {devices.length > 1 && !permissionDenied && (
        <select
          value={selectedDeviceId}
          onChange={handleDeviceChange}
          className="absolute top-1 left-1 bg-black/60 text-white text-[10px] rounded px-1 py-0.5 border border-white/20 focus:outline-none max-w-[120px] truncate"
        >
          {devices.map((d) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || `摄像头 ${d.deviceId.slice(0, 8)}`}
            </option>
          ))}
        </select>
      )}

      {/* Camera label */}
      <span className="absolute bottom-1 left-1 text-[10px] text-white/60 bg-black/40 px-1 py-0.5 rounded">
        CAM
      </span>

      {/* Permission denied overlay */}
      {permissionDenied && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80 text-white p-4">
          <svg className="w-8 h-8 mb-2 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
          </svg>
          <p className="text-xs text-center text-white/80 mb-2">摄像头权限被拒绝</p>
          <button
            onClick={handleRetry}
            className="text-xs bg-white/20 hover:bg-white/30 rounded px-2 py-1 transition-colors"
          >
            重试
          </button>
        </div>
      )}

      {/* Error overlay */}
      {error && !permissionDenied && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80 text-white p-4">
          <p className="text-xs text-center text-white/80 mb-2">{error}</p>
          <button
            onClick={handleRetry}
            className="text-xs bg-white/20 hover:bg-white/30 rounded px-2 py-1 transition-colors"
          >
            重试
          </button>
        </div>
      )}
    </div>
  );
};
