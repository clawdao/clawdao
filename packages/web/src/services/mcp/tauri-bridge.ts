/**
 * MCP Bridge Tauri Plugin TypeScript Wrapper
 *
 * Frontend API for interacting with MCP servers via the Rust backend.
 * Provides process management, JSON-RPC communication, and tool discovery.
 */

import { invoke } from '@/services/tauri';
import type { MCPServerConfig, MCPServerStatus } from './types';

// ============================================================================
// Types
// ============================================================================

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ServerCapabilities {
  tools?: Record<string, unknown>;
  resources?: Record<string, unknown>;
  prompts?: Record<string, unknown>;
}

export interface ServerInfo {
  name: string;
  version: string;
}

export interface InitializeResult {
  protocol_version: string;
  capabilities: ServerCapabilities;
  server_info: ServerInfo;
}

export interface ToolsListResult {
  tools: ToolDefinition[];
}

export interface ToolCallResult {
  content?: Array<{ type: string; text?: string }>;
  isError?: boolean;
}

// ============================================================================
// MCP Bridge API
// ============================================================================

/**
 * MCP Bridge Service
 * Wraps Tauri invoke calls for MCP server management
 */
class MCBBridgeService {
  /**
   * Start an MCP server process
   */
  async startServer(
    id: string,
    command: string,
    args: string[] = [],
    env: Record<string, string> = {}
  ): Promise<void> {
    await invoke('mcp_start_server', {
      id,
      command,
      args,
      env,
    });
  }

  /**
   * Stop an MCP server process
   */
  async stopServer(id: string): Promise<void> {
    await invoke('mcp_stop_server', { id });
  }

  /**
   * List running MCP servers
   */
  async listServers(): Promise<string[]> {
    return invoke('mcp_list_servers');
  }

  /**
   * Check if a server is running
   */
  async isRunning(id: string): Promise<boolean> {
    return invoke('mcp_is_running', { id });
  }

  /**
   * Initialize an MCP server (send initialize request)
   */
  async initializeServer(id: string): Promise<InitializeResult> {
    return invoke('mcp_initialize_server', { id });
  }

  /**
   * List available tools from an MCP server
   */
  async listTools(id: string): Promise<ToolDefinition[]> {
    return invoke('mcp_list_tools', { id });
  }

  /**
   * Call an MCP tool
   */
  async callTool(
    id: string,
    toolName: string,
    arguments_: Record<string, unknown> = {}
  ): Promise<ToolCallResult> {
    return invoke('mcp_call_tool', {
      id,
      toolName,
      arguments: arguments_,
    });
  }

  /**
   * Substitute environment variables in a string
   * Replaces ${VAR_NAME} patterns with values from env
   */
  async substituteEnv(
    text: string,
    env: Record<string, string>
  ): Promise<string> {
    return invoke('mcp_substitute_env', { text, env });
  }
}

// Singleton instance
export const mcpBridge = new MCBBridgeService();

// ============================================================================
// High-Level MCP Server Manager
// ============================================================================

/**
 * High-level MCP Server Manager
 * Integrates with the existing mcpRegistry service
 */
class MCPFullManager {
  private serverConfigs: Map<string, MCPServerConfig> = new Map();
  private serverStatuses: Map<string, MCPServerStatus> = new Map();

  /**
   * Register an MCP server configuration
   */
  registerServer(config: MCPServerConfig): void {
    this.serverConfigs.set(config.id, config);
  }

  /**
   * Unregister an MCP server configuration
   */
  unregisterServer(id: string): void {
    this.serverConfigs.delete(id);
  }

  /**
   * Get server configuration
   */
  getConfig(id: string): MCPServerConfig | undefined {
    return this.serverConfigs.get(id);
  }

  /**
   * Start an MCP server by config
   */
  async startServer(config: MCPServerConfig): Promise<void> {
    if (!config.command) {
      throw new Error('Server config must have a command');
    }

    // Check if already running
    const running = await mcpBridge.isRunning(config.id);
    if (running) {
      console.log(`[MCP] Server ${config.id} is already running`);
      return;
    }

    // Substitute environment variables
    let command = config.command;
    if (config.requiredEnvKeys && config.requiredEnvKeys.length > 0) {
      // In a full implementation, we'd get env values from a secure store
      // For now, just use the command as-is
      console.log(`[MCP] Starting server with required env keys:`, config.requiredEnvKeys);
    }

    // Build env map from headers (for HTTP-based auth)
    const env: Record<string, string> = {};
    if (config.headers) {
      for (const [key, value] of Object.entries(config.headers)) {
        if (typeof value === 'string') {
          env[key] = value;
        }
      }
    }

    // Start the server
    await mcpBridge.startServer(
      config.id,
      command,
      config.defaultArgs || [],
      env
    );

    // Initialize and discover tools
    try {
      const initResult = await mcpBridge.initializeServer(config.id);
      console.log(`[MCP] Server ${config.id} initialized:`, initResult.server_info);

      const tools = await mcpBridge.listTools(config.id);
      console.log(`[MCP] Server ${config.id} has ${tools.length} tools`);

      // Update status
      this.serverStatuses.set(config.id, {
        serverId: config.id,
        enabled: config.enabled,
        running: true,
      });
    } catch (error) {
      console.error(`[MCP] Failed to initialize server ${config.id}:`, error);
      // Server is running but initialization failed
      this.serverStatuses.set(config.id, {
        serverId: config.id,
        enabled: config.enabled,
        running: false,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  /**
   * Stop an MCP server
   */
  async stopServer(id: string): Promise<void> {
    await mcpBridge.stopServer(id);
    this.serverStatuses.set(id, {
      serverId: id,
      enabled: this.serverConfigs.get(id)?.enabled || false,
      running: false,
    });
  }

  /**
   * Call a tool on a running server
   */
  async callTool(
    serverId: string,
    toolName: string,
    args: Record<string, unknown> = {}
  ): Promise<ToolCallResult> {
    const running = await mcpBridge.isRunning(serverId);
    if (!running) {
      throw new Error(`Server ${serverId} is not running`);
    }
    return mcpBridge.callTool(serverId, toolName, args);
  }

  /**
   * Get server status
   */
  getStatus(id: string): MCPServerStatus {
    return (
      this.serverStatuses.get(id) || {
        serverId: id,
        enabled: this.serverConfigs.get(id)?.enabled || false,
        running: false,
      }
    );
  }

  /**
   * List all server statuses
   */
  getAllStatuses(): Map<string, MCPServerStatus> {
    return new Map(this.serverStatuses);
  }
}

// Singleton instance
export const mcpManager = new MCPFullManager();

export default mcpBridge;
