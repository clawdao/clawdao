/**
 * MCP (Model Context Protocol) Adapter
 * Supports stdio and HTTP/SSE transports.
 */
import { BaseAgentAdapter } from './base';
import { extractTaskMessage } from '@clawdao/shared-utils';
import { ERRORS } from '@clawdao/shared-types';
import type { AgentInstance, Task, TaskResult } from '@clawdao/shared-types';
import { mcpBridge, type ToolDefinition, type ToolCallResult } from '../mcp/tauri-bridge';

export interface MCPConfig {
  transport: 'stdio' | 'http';
  /** For stdio: command to spawn */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  /** For HTTP: base URL */
  baseUrl?: string;
  headers?: Record<string, string>;
}

export interface MCPTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/**
 * MCP Client for stdio transport
 */
class MCPStdioClient {
  private serverId: string;
  private config: MCPConfig;
  private messageId = 0;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (err: Error) => void }>();
  private _tools: ToolDefinition[] = [];

  constructor(serverId: string, config: MCPConfig) {
    this.serverId = serverId;
    this.config = config;
    console.log('[MCP] Stdio client config:', config.command);
  }

  async connect(): Promise<void> {
    if (!this.config.command) {
      throw new Error('MCP config must have a command');
    }

    try {
      // Start the server via Tauri plugin
      await mcpBridge.startServer(
        this.serverId,
        this.config.command,
        this.config.args || [],
        this.config.env || {}
      );

      // Initialize the server
      const initResult = await mcpBridge.initializeServer(this.serverId);
      console.log('[MCP] Server initialized:', initResult.server_info);

      // Discover tools
      this._tools = await mcpBridge.listTools(this.serverId);
      console.log('[MCP] Discovered tools:', this._tools.map(t => t.name));
    } catch (error) {
      console.error('[MCP] Failed to connect:', error);
      throw error;
    }
  }

  async listTools(): Promise<MCPTool[]> {
    return this._tools.map(t => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    }));
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<any> {
    try {
      const result = await mcpBridge.callTool(this.serverId, name, args);
      // Parse MCP tool result format
      if (result.content && Array.isArray(result.content)) {
        return result.content.map(c => c.text || '').join('\n');
      }
      return result;
    } catch (error) {
      console.error('[MCP] Tool call failed:', error);
      throw error;
    }
  }

  disconnect(): void {
    mcpBridge.stopServer(this.serverId).catch(err => {
      console.error('[MCP] Failed to stop server:', err);
    });
  }
}

/**
 * MCP Client for HTTP/SSE transport
 */
class MCPHTTPClient {
  private baseUrl: string;
  private headers: Record<string, string>;

  constructor(config: MCPConfig) {
    this.baseUrl = config.baseUrl || 'http://localhost:3000';
    this.headers = config.headers || {};
  }

  disconnect(): void {
    // HTTP client has no persistent connection to close
  }

  async listTools(): Promise<MCPTool[]> {
    const res = await fetch(`${this.baseUrl}/tools`, {
      headers: this.headers,
    });
    if (!res.ok) throw new Error(`Failed to list tools: ${res.status}`);
    const data = await res.json();
    return data.tools || [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<any> {
    const res = await fetch(`${this.baseUrl}/tools/${name}`, {
      method: 'POST',
      headers: { ...this.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!res.ok) throw new Error(`Failed to call tool ${name}: ${res.status}`);
    return res.json();
  }
}

/**
 * MCP Agent Adapter
 * Wraps an MCP server as an Agent that can discover and execute tools.
 */
export class MCPAdapter extends BaseAgentAdapter {
  readonly type = 'mcp';
  readonly config = {
    id: 'mcp',
    name: 'mcp',
    displayName: 'MCP Server',
    description: 'Model Context Protocol server for external tool execution.',
    icon: '',
    version: '1.0.0',
    author: 'ClawDao',
    tags: ['mcp', 'tools', 'protocol'],
  };

  private mcpConfig: MCPConfig | null = null;
  private client: MCPStdioClient | MCPHTTPClient | null = null;
  private tools: MCPTool[] = [];

  async detect(): Promise<boolean> {
    // MCP servers are detected by configuration, not by command
    return this.mcpConfig !== null;
  }

  async install(): Promise<{ success: boolean; output: string }> {
    return {
      success: false,
      output: 'MCP servers cannot be installed automatically. Please configure a server in Settings.',
    };
  }

  async start(config: Record<string, unknown>): Promise<AgentInstance> {
    const id = config.id as string;
    this.mcpConfig = config.mcpConfig as MCPConfig;

    if (!this.mcpConfig) {
      throw new Error('MCP config required');
    }

    // Create client with server ID
    if (this.mcpConfig.transport === 'stdio') {
      this.client = new MCPStdioClient(id, this.mcpConfig);
      await this.client.connect();
    } else {
      this.client = new MCPHTTPClient(this.mcpConfig);
    }

    // Discover tools
    try {
      this.tools = await this.client.listTools();
    } catch (e) {
      console.warn('[MCP] Failed to list tools:', e);
    }

    const instance: AgentInstance = {
      id,
      agentType: this.type,
      status: 'running',
      config: { ...config, tools: this.tools },
    };

    this.instances.set(id, instance);

    // Register with Bus
    try {
      await this.registerWithBus(
        id,
        `mcp-${id}`,
        ['input:text', 'output:gen-ai:chat:message', 'output:clawdao:tool-call'],
        18790
      );
      this.registerBusConsumer(id, 'input:text', 'consumer');
    } catch (e) {
      console.warn('[MCP] Bus registration failed:', e);
    }

    return instance;
  }

  async stop(instanceId: string): Promise<void> {
    this.unregisterFromBus(instanceId);
    this.client?.disconnect();
    this.client = null;
    this.tools = [];

    const instance = this.instances.get(instanceId);
    if (instance) {
      instance.status = 'stopped';
    }
  }

  async execute(_instanceId: string, task: Task): Promise<TaskResult> {
    const message = extractTaskMessage(task);
    if (!message) {
      const err = '[MCPAdapter] Task message is empty or invalid. Possible cause: payload key mismatch (expected "content" or "message")';
      console.error(err, 'Task payload keys:', Object.keys(task.payload));
      return {
        taskId: task.id,
        success: false,
        error: err,
        data: {
          text: err,
          code: ERRORS.ADAPTER_EXECUTION_ERROR.code,
        },
      };
    }

    // Tool execution: parse @toolname from message
    const toolMatch = message.match(/@(\w+)\s*(.*)/);
    if (toolMatch && this.client) {
      const toolName = toolMatch[1];
      const toolArgs = toolMatch[2];
      try {
        const result = await this.client.callTool(toolName, { input: toolArgs });
        return {
          taskId: task.id,
          success: true,
          data: { text: JSON.stringify(result), tool: toolName },
        };
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        return {
          taskId: task.id,
          success: false,
          error,
          data: { code: ERRORS.ADAPTER_EXECUTION_ERROR.code },
        };
      }
    }

    // No tool match — if tools are available, return an informative message
    if (this.tools.length > 0) {
      const toolNames = this.tools.map((t) => `@${t.name}`).join(', ');
      return {
        taskId: task.id,
        success: true,
        data: {
          text: `可用工具: ${toolNames}。请使用 @工具名 来调用工具。`,
          availableTools: this.tools.map((t) => t.name),
        },
      };
    }

    return {
      taskId: task.id,
      success: true,
      data: { text: 'MCP Server connected but no tools discovered.' },
    };
  }

  protected async onInputText(instanceId: string, text: string, sessionId?: string): Promise<string> {
    const result = await this.execute(instanceId, {
      id: crypto.randomUUID(),
      type: 'chat',
      payload: { content: text },
      sessionId: sessionId || 'default',
    });

    if (result.success) {
      const responseText = (result.data?.text as string) || 'Done';
      this.sendOutputToBus(instanceId, responseText, sessionId, { tool: result.data?.tool });
      return responseText;
    } else {
      const err = `Error: ${result.error}`;
      this.sendOutputToBus(instanceId, err, sessionId, { error: true });
      return err;
    }
  }

  getTools(): MCPTool[] {
    return this.tools;
  }
}

export const mcpAdapter = new MCPAdapter();
