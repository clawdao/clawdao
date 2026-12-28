/**
 * 连接（端口 / 进程）监控与清理
 *
 * 后端：`apps/desktop/src-tauri/src/endpoints/`
 * （快照 / 探测 / 归属判定 / 孤儿清理三个 tauri command）
 *
 * 用法：在需要展示的地方挂 `<EndpointMonitor />` 即可，它自带 3s 轮询。
 */

export * from './types';

export { EndpointMonitor } from './components/EndpointMonitor';

export { useEndpoints, ENDPOINTS_POLL_MS } from './hooks/useEndpoints';

export { fetchEndpoints, probePort, cleanOrphan, stopEndpoint } from './service';
