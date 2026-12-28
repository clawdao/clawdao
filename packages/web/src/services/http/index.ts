/**
 * services/http — Sub-Plan F-3 U1/U3
 *
 * Public exports for the HTTP gateway layer and WebSocket service.
 */
export {
  // Tauri lifecycle commands
  startGateway,
  stopGateway,
  getGatewayStatus,
  getGatewayToken,
  restartGateway,
  // HTTP API
  listMcpTools,
  listSessions,
  gatewayHealth,
  ensureGateway,
  // Types
  type GatewayInfo,
  type GatewayStartResult,
  type AgentEvent,
} from './gatewayService';

export {
  // WebSocket
  GatewayWs,
  createSessionWs,
  type WsMessage,
  type WsOptions,
} from './ws';