/**
 * ClawDao Agent SDK
 * 
 * A lightweight SDK for creating custom agents that integrate with
 * the ClawDao Agent Runtime via the Module Bus protocol.
 * 
 * @example
 * ```typescript
 * import { createAgent, defineAgentConfig } from '@clawdao/agent-sdk';
 * 
 * const myAgent = createAgent({
 *   config: defineAgentConfig({
 *     id: 'my-agent',
 *     displayName: 'My Agent',
 *     description: 'A custom agent',
 *   }),
 *   onInputText: async (text, sessionId) => {
 *     return `You said: ${text}`;
 *   },
 * });
 * 
 * await myAgent.connect('ws://localhost:18790');
 * ```
 */

export interface AgentManifest {
  apiVersion: string;
  kind: 'Agent';
  metadata: {
    name: string;
    displayName: string;
    description: string;
    icon?: string;
    version: string;
    author: string;
    tags: string[];
  };
  spec: {
    type: string;
    possibleEvents: string[];
  };
}

export interface AgentConfig {
  id: string;
  name: string;
  displayName: string;
  description: string;
  icon?: string;
  version: string;
  author: string;
  tags: string[];
}

export interface AgentOptions {
  config: AgentConfig;
  onInputText: (text: string, sessionId?: string) => Promise<string>;
  onInputVoice?: (text: string, sessionId?: string) => Promise<string>;
}

export interface ConnectedAgent {
  disconnect: () => void;
  sendOutput: (text: string, sessionId?: string, extra?: Record<string, unknown>) => void;
}

/**
 * Define agent configuration with defaults.
 */
export function defineAgentConfig(config: Partial<AgentConfig> & { id: string; displayName: string }): AgentConfig {
  return {
    name: config.id,
    description: '',
    version: '1.0.0',
    author: 'Anonymous',
    tags: [],
    ...config,
  };
}

/**
 * Create an agent that can connect to the Module Bus.
 */
export function createAgent(options: AgentOptions): {
  config: AgentConfig;
  connect: (url: string, moduleName?: string) => Promise<ConnectedAgent>;
} {
  return {
    config: options.config,
    connect: async (url: string, moduleName?: string) => {
      const ws = new WebSocket(url);
      const name = moduleName || `${options.config.id}-agent`;

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Connection timeout')), 10000);
        ws.onopen = () => {
          clearTimeout(timeout);

          // Announce module
          const announce = {
            json: {
              type: 'module:announce',
              data: {
                name,
                identity: {
                  id: name,
                  kind: 'plugin',
                  plugin: {
                    id: options.config.id,
                    version: options.config.version,
                  },
                },
                possibleEvents: ['input:text', 'input:voice', 'output:gen-ai:chat:message'],
              },
            },
            meta: {},
          };
          ws.send(JSON.stringify(announce));

          // Register consumer
          const consumer = {
            json: {
              type: 'module:consumer:register',
              data: { event: 'input:text', mode: 'consumer' },
            },
            meta: {},
          };
          ws.send(JSON.stringify(consumer));

          resolve();
        };
        ws.onerror = (err) => {
          clearTimeout(timeout);
          reject(new Error(`WebSocket error: ${err}`));
        };
      });

      // Listen for incoming events
      ws.onmessage = async (ev) => {
        try {
          const envelope = JSON.parse(ev.data);
          const event = envelope.json;

          if (event.type === 'input:text') {
            const text = event.data?.text as string;
            const sessionId = event.data?.sessionId as string | undefined;
            if (text) {
              const response = await options.onInputText(text, sessionId);
              const output = {
                json: {
                  type: 'output:gen-ai:chat:message',
                  data: {
                    text: response,
                    sessionId: sessionId || 'default',
                    timestamp: new Date().toISOString(),
                    sourceModule: name,
                  },
                },
                meta: {},
              };
              ws.send(JSON.stringify(output));
            }
          }

          if (event.type === 'input:voice' && options.onInputVoice) {
            const text = event.data?.text as string;
            const sessionId = event.data?.sessionId as string | undefined;
            if (text) {
              const response = await options.onInputVoice(text, sessionId);
              const output = {
                json: {
                  type: 'output:gen-ai:chat:message',
                  data: {
                    text: response,
                    sessionId: sessionId || 'default',
                    timestamp: new Date().toISOString(),
                    sourceModule: name,
                  },
                },
                meta: {},
              };
              ws.send(JSON.stringify(output));
            }
          }
        } catch (e) {
          console.error('[AgentSDK] Failed to handle message:', e);
        }
      };

      return {
        disconnect: () => {
          ws.close();
        },
        sendOutput: (text: string, sessionId?: string, extra?: Record<string, unknown>) => {
          const output = {
            json: {
              type: 'output:gen-ai:chat:message',
              data: {
                text,
                sessionId: sessionId || 'default',
                timestamp: new Date().toISOString(),
                sourceModule: name,
                ...extra,
              },
            },
            meta: {},
          };
          ws.send(JSON.stringify(output));
        },
      };
    },
  };
}

// ───────────────────────────────────────────────
// Tool Calling Support
// ───────────────────────────────────────────────

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCallRequest {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolCallResult {
  id: string;
  result: unknown;
  error?: string;
}

export type ToolHandler = (args: Record<string, unknown>) => Promise<unknown>;

export interface AgentWithToolsOptions extends AgentOptions {
  tools?: Array<{ definition: ToolDefinition; handler: ToolHandler }>;
}

/**
 * Create an agent with tool calling support.
 */
export function createAgentWithTools(options: AgentWithToolsOptions): {
  config: AgentConfig;
  connect: (url: string, moduleName?: string) => Promise<ConnectedAgent>;
} {
  return {
    config: options.config,
    connect: async (url: string, moduleName?: string) => {
      const baseAgent = await createAgent(options).connect(url, moduleName);
      const ws = new WebSocket(url);
      const name = moduleName || `${options.config.id}-agent`;

      // Tool call handler
      ws.onmessage = async (ev) => {
        try {
          const envelope = JSON.parse(ev.data);
          const event = envelope.json;

          if (event.type === 'tool-call' && options.tools) {
            const toolCall = event.data as ToolCallRequest;
            const tool = options.tools.find((t) => t.definition.name === toolCall.name);

            if (tool) {
              try {
                const result = await tool.handler(toolCall.arguments);
                const output = {
                  json: {
                    type: 'tool-result',
                    data: {
                      id: toolCall.id,
                      result,
                    } as ToolCallResult,
                  },
                  meta: {},
                };
                ws.send(JSON.stringify(output));
              } catch (e) {
                const output = {
                  json: {
                    type: 'tool-result',
                    data: {
                      id: toolCall.id,
                      result: null,
                      error: e instanceof Error ? e.message : String(e),
                    } as ToolCallResult,
                  },
                  meta: {},
                };
                ws.send(JSON.stringify(output));
              }
            }
          }
        } catch (e) {
          console.error('[AgentSDK] Tool call failed:', e);
        }
      };

      return {
        ...baseAgent,
        disconnect: () => {
          ws.close();
          baseAgent.disconnect();
        },
      };
    },
  };
}

/**
 * Generate a YAML manifest for this agent.
 */
export function generateManifest(config: AgentConfig, tools?: ToolDefinition[]): AgentManifest {
  return {
    apiVersion: 'v1',
    kind: 'Agent',
    metadata: {
      name: config.id,
      displayName: config.displayName,
      description: config.description,
      icon: config.icon,
      version: config.version,
      author: config.author,
      tags: config.tags,
    },
    spec: {
      type: config.id,
      possibleEvents: ['input:text', 'input:voice', 'output:gen-ai:chat:message', 'tool-call', 'tool-result'],
      ...(tools ? { tools } : {}),
    },
  };
}
