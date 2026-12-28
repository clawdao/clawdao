import { invoke } from '../../services/tauri';
import { open } from '@tauri-apps/plugin-shell';
import { ERRORS } from '@clawdao/shared-types';
import type {
  AgentInstance,
  Task,
  TaskResult,
} from '@clawdao/shared-types';
import { extractTaskMessage } from '@clawdao/shared-utils';
import { BaseAgentAdapter } from './base';
import { buildWorkspaceEnv } from '../workspaceEnv';

/**
 * OpenCode Adapter
 * Manages OpenCode agent lifecycle via its OpenAPI REST API and SSE events.
 */
export class OpenCodeAdapter extends BaseAgentAdapter {
  readonly type = 'opencode';
  readonly config = {
    id: 'opencode',
    name: 'opencode',
    displayName: 'OpenCode',
    description:
      'AI coding agent with multi-client support. Runs as a local server with OpenAPI-compatible REST API.',
    icon: 'https://opencode.ai/favicon.ico',
    version: '1.0.0',
    author: 'OpenCode Team',
    tags: ['coding', 'cli', 'open-source'],
  };

  /** Cache OpenCode session IDs per instance to avoid creating a new session for every message. */
  private sessionIds: Map<string, string> = new Map();

  async detect(): Promise<boolean> {
    try {
      return await invoke<boolean>('detect_agent', { command: 'opencode' });
    } catch {
      return false;
    }
  }

  async install(): Promise<{ success: boolean; output: string }> {
    const platform = navigator.platform.toLowerCase();
    let command = '';

    if (platform.includes('mac')) {
      command = 'brew install opencode';
    } else if (platform.includes('linux')) {
      command = 'curl -fsSL https://opencode.ai/install.sh | sh';
    } else {
      command = 'winget install OpenCode';
    }

    await open(`https://opencode.ai/docs/install`);
    return {
      success: false,
      output: `OpenCode not installed. Please run: ${command}\nOr visit https://opencode.ai/docs/install`,
    };
  }

  async start(config: Record<string, unknown>): Promise<AgentInstance> {
    const installed = await this.detect();
    if (!installed) {
      const installResult = await this.install();
      if (!installResult.success) {
        throw new Error(
          `❌ OpenCode 未安装。请运行以下命令安装：\n` +
            `macOS: brew install opencode\n` +
            `Linux: curl -fsSL https://opencode.ai/install.sh | sh\n` +
            `或访问 https://opencode.ai/docs/install`
        );
      }
      // After install, try again
      const retry = await this.detect();
      if (!retry) {
        throw new Error(
          'OpenCode 安装后仍未检测到。请重启应用后重试。'
        );
      }
    }

    const id = config.id as string;
    const clawdaoPort = 6001;

    // Build workspace environment variables (XDG_* redirection)
    let workspaceEnv: Record<string, string> = {};
    try {
      const { store } = await import('../../store');
      const state = store.getState() as { file: { scopes: { space: { rootPath: string } } } };
      const rootPath = state.file.scopes.space.rootPath;
      if (rootPath) {
        workspaceEnv = await buildWorkspaceEnv('opencode', rootPath);
      }
    } catch (e) {
      console.warn('[OpenCodeAdapter] Failed to build workspace env:', e);
    }

    // Rust will allocate a port, spawn the process, and run a health check.
    // It returns a fully populated AgentInstance on success, or an error if
    // the process fails to start or the port never opens.
    let instance: AgentInstance;
    try {
      instance = await invoke<AgentInstance>('spawn_agent', {
        req: {
          id,
          agentType: this.type,
          command: 'opencode',
          args: ['serve', '--port', '0', '--cors', `http://localhost:${clawdaoPort}`],
          envVars: { ...workspaceEnv },
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`❌ 启动 OpenCode 失败: ${msg}`);
    }

    // Store locally and subscribe to SSE events.
    this.instances.set(id, instance);
    if (instance.port) {
      this.setupSSE(id, instance.port);
    }

    // Register as independent module on module bus
    try {
      await this.registerWithBus(
        id,
        `opencode-${id}`,
        ['input:text', 'input:text:voice', 'input:voice', 'output:gen-ai:chat:message'],
        18790
      );
      this.registerBusConsumer(id, 'input:text', 'consumer');
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e);
      console.error('[OpenCode] Bus registration failed:', errMsg);
      // Mark instance as error — do NOT silently swallow
      instance.status = 'error';
      this.sendOutputToBus(
        id,
        `❌ OpenCode Bus 注册失败: ${errMsg}\n请检查总线 server-runtime 是否正常运行（端口 18790）。`,
        undefined,
        { error: true }
      );
    }

    return instance;
  }

  async stop(instanceId: string): Promise<void> {
    this.unregisterFromBus(instanceId);
    this.sessionIds.delete(instanceId);
    await invoke('kill_agent', { id: instanceId });

    const instance = this.instances.get(instanceId);
    if (instance) {
      instance.status = 'stopped';
    }

    const es = this.eventSourceMap.get(instanceId);
    if (es) {
      es.close();
      this.eventSourceMap.delete(instanceId);
    }
  }

  /**
   * Handle input:text from ClawDao Module Bus.
   * Creates a session, sends the message, and sends output back to Bus.
   */
  protected async onInputText(
    instanceId: string,
    text: string,
    sessionId?: string,
    _skipBus?: boolean,
    history?: Array<{ role: string; content: string; agentName?: string }>
  ): Promise<string> {
    const instance = this.instances.get(instanceId);
    if (!instance || !instance.port) {
      const err = '❌ OpenCode Agent 实例未找到或未运行。请先启动 Agent。';
      console.error('[OpenCodeAdapter]', err);
      this.sendOutputToBus(instanceId, err, sessionId, { error: true });
      return err;
    }

    // Inject conversation history into the message so OpenCode has full context
    let messageText = text;
    if (history && history.length > 0) {
      const contextLines = history
        .map((h) => {
          const name = h.agentName || (h.role === 'user' ? 'User' : 'Assistant');
          return `${name}: ${h.content}`;
        })
        .join('\n');
      messageText = `[Conversation Context]\n${contextLines}\n\n[Current Task]\n${text}`;
      console.log('[OpenCodeAdapter] Injected history context, message length:', messageText.length);
    }

    // ── Memory v2 write-side safety net (Phase 2 + v2.16-003-audit) ──
    // Same shape as the OpenClaw adapter: if the user types "记住 X" in a
    // session, OpenCode's own server (and its config / workspace) won't
    // forward that to ClawDao's v2 memory store. We classify the intent,
    // write to v2 ourselves, and short-circuit BEFORE the prompt hits
    // OpenCode. The user sees a confirmation in the session.
    //
    // Dynamic import avoids the circular dep with services/memory → adapters.
    try {
      const { runMemoryFallback } = await import('../../stage/services/ceo-chat-service');
      const { store } = await import('../../store');
      const employees = (store.getState() as any).employees?.items ?? [];
      const modelState = (store.getState() as any).model;
      const mem = await runMemoryFallback({
        text: messageText,
        employees,
        modelState,
        channel: 'opencode-bus',
        onWritten: (intent, id) => {
          const summary = `✅ 已记录到系统长期记忆（${intent.type}）：\n\n${intent.content}\n\n— id: ${id}`;
          this.sendOutputToBus(instanceId, summary, sessionId, { source: 'memory-fallback' });
        },
      });
      if (mem.handled) {
        console.log('[OpenCodeAdapter] memory-fallback wrote:', mem.id, '— short-circuit server call');
        return '';
      }
    } catch (e) {
      // Non-fatal: proceed with the normal server call.
      console.warn('[OpenCodeAdapter] memory-fallback precheck failed (non-fatal):', e);
    }

    try {
      const baseUrl = `http://localhost:${instance.port}`;

      // 1. Get or create a session (opencode API: POST /session)
      let openCodeSessionId = this.sessionIds.get(instanceId);
      if (!openCodeSessionId) {
        console.log('[OpenCodeAdapter] Creating new session for instance:', instanceId);
        const sessionRes = await fetch(`${baseUrl}/session`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        const sessionBody = await sessionRes.text();
        console.log('[OpenCodeAdapter] Create session response:', sessionRes.status, sessionBody.slice(0, 200));
        if (!sessionRes.ok) {
          throw new Error(`创建 Session 失败: HTTP ${sessionRes.status} - ${sessionBody.slice(0, 200)}`);
        }
        const session = JSON.parse(sessionBody) as { id: string };
        openCodeSessionId = session.id;
        this.sessionIds.set(instanceId, openCodeSessionId);
      }

      // 2. Send the prompt/message (opencode API: POST /session/{id}/message)
      const payload = { parts: [{ type: 'text', text: messageText }] };
      console.log('[OpenCodeAdapter] Sending message to session', openCodeSessionId, 'payload:', JSON.stringify(payload));

      const msgRes = await fetch(`${baseUrl}/session/${openCodeSessionId}/message`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const msgBody = await msgRes.text();
      console.log('[OpenCodeAdapter] Message response:', msgRes.status, msgBody.slice(0, 500));

      if (!msgRes.ok) {
        // Parse error body for better diagnostics
        let friendlyErr = `发送消息失败: HTTP ${msgRes.status}`;
        try {
          const errJson = JSON.parse(msgBody) as Record<string, unknown>;
          const errName = errJson.name as string | undefined;
          const errData = errJson.data as Record<string, unknown> | undefined;
          if (errName === 'ProviderModelNotFoundError') {
            const providerID = errData?.providerID as string;
            const modelID = errData?.modelID as string;
            const suggestions = (errData?.suggestions as string[]) || [];
            friendlyErr =
              `❌ OpenCode Provider 配置错误\n` +
              `Provider: ${providerID}\n` +
              `Model: ${modelID}\n` +
              `建议: ${suggestions.join(', ') || '请检查 ~/.config/opencode/opencode.json 中的 provider 配置'}\n` +
              `请运行 \`opencode\` 配置正确的 Provider 和 Model 后再试。`;
          } else if (errName === 'BadRequest' && errData?.message) {
            friendlyErr = `❌ OpenCode 请求格式错误: ${errData.message}`;
          } else {
            friendlyErr = `❌ OpenCode 错误 (${errName || 'Unknown'}): ${JSON.stringify(errData || msgBody).slice(0, 200)}`;
          }
        } catch {
          friendlyErr = `❌ OpenCode 错误: ${msgBody.slice(0, 200)}`;
        }
        throw new Error(friendlyErr);
      }

      // Note: The actual response will come through SSE, which is handled by setupSSE.
      // Return empty so the SessionPanel placeholder stays until the real SSE text arrives.
      return '';
    } catch (error) {
      const err = error instanceof Error ? error.message : String(error);
      console.error('[OpenCodeAdapter] onInputText error:', err);
      this.sendOutputToBus(instanceId, err, sessionId, { error: true });
      return err;
    }
  }

  /**
   * Execute a task via the CEO task queue.
   *
   * This path is used when the CEO Scheduler dispatches tasks to this agent.
   * Delegates to onInputText() for the actual execution, with the response
   * routed back through TaskResult rather than the bus.
   *
   * @see onInputText for the bus-driven execution path.
   */
  async execute(instanceId: string, task: Task): Promise<TaskResult> {
    const message = extractTaskMessage(task);
    if (!message) {
      const err = '[OpenCodeAdapter] Task message is empty or invalid. Possible cause: payload key mismatch (expected "content" or "message")';
      console.error(err, 'Task payload keys:', Object.keys(task.payload));
      return {
        taskId: task.id,
        success: false,
        error: err,
        data: { text: err, code: ERRORS.ADAPTER_EXECUTION_ERROR.code },
      };
    }
    const payload = task.payload as Record<string, unknown>;
    const history = payload.history as Array<{ role: string; content: string; agentName?: string }> | undefined;
    const responseText = await this.onInputText(instanceId, message, task.id, true, history);
    const isError = responseText.startsWith('❌ ') || responseText.startsWith('Error:');
    return {
      taskId: task.id,
      success: !isError,
      error: isError ? responseText : undefined,
      data: {
        text: responseText,
        mode: 'bus-event-driven',
        ...(isError ? { code: ERRORS.ADAPTER_EXECUTION_ERROR.code } : {}),
      },
    };
  }

  private setupSSE(instanceId: string, port: number): void {
    try {
      // OpenCode serve exposes events via /event (SSE endpoint)
      const es = new EventSource(`http://localhost:${port}/event`);
      this.eventSourceMap.set(instanceId, es);

      // Buffer for accumulating text fragments before sending to Bus.
      // This prevents flooding the UI with one message per SSE event.
      let textBuffer = '';
      let lastFlushTime = Date.now();
      let flushTimer: ReturnType<typeof setTimeout> | null = null;
      const FLUSH_INTERVAL_MS = 500;
      const BUFFER_SIZE_THRESHOLD = 2000;

      const flushBuffer = (force = false) => {
        if (!textBuffer) return;
        const now = Date.now();
        if (force || textBuffer.length >= BUFFER_SIZE_THRESHOLD || now - lastFlushTime >= FLUSH_INTERVAL_MS) {
          this.sendOutputToBus(instanceId, textBuffer, undefined, {
            source: 'sse',
            eventType: 'message.part.updated',
          });
          textBuffer = '';
          lastFlushTime = now;
        }
      };

      const scheduleFlush = () => {
        if (flushTimer) clearTimeout(flushTimer);
        flushTimer = setTimeout(() => flushBuffer(true), FLUSH_INTERVAL_MS);
      };

      es.onmessage = (event) => {
        let data: Record<string, unknown>;
        try {
          // OpenCode may split large JSON across multiple SSE data: lines.
          // EventSource concatenates them with \n — remove newlines before parsing.
          const cleaned = event.data.replace(/\n/g, '');
          data = JSON.parse(cleaned);
        } catch {
          // Not valid JSON — only forward if it looks like plain text (not raw JSON)
          const raw = event.data.trim();
          if (raw && !raw.startsWith('{') && !raw.startsWith('[')) {
            this.sendOutputToBus(instanceId, raw, undefined, { source: 'sse-raw-text' });
          }
          return;
        }

        // ── Event filtering: only process events that carry user-facing content ──
        const eventType = data.type as string | undefined;

        // 1. Drop heartbeat and transport noise
        if (
          eventType === 'server.heartbeat' ||
          eventType === 'transport:connection:heartbeat'
        ) {
          return;
        }

        // 2. Drop lifecycle events that have no content
        if (
          eventType === 'session.created' ||
          eventType === 'session.updated' ||
          eventType === 'message.created' ||
          eventType === 'message.updated'
        ) {
          return;
        }

        // 3. Accumulate streaming text fragments
        if (eventType === 'message.part.updated') {
          const properties = data.properties as Record<string, unknown> | undefined;
          const part = properties?.part as Record<string, unknown> | undefined;
          if (!part) return;

          if (part.type === 'text' && part.text) {
            textBuffer += String(part.text);
            flushBuffer();
            scheduleFlush();
          } else if (part.type === 'tool') {
            const toolName = String(part.tool || 'unknown');
            const state = (part.state as Record<string, unknown>) || {};
            const status = String(state.status || 'running');
            const input = (state.input as Record<string, unknown>) || {};
            const content = input.content as string | undefined;

            // Flush any pending text before showing tool status
            flushBuffer(true);
            if (flushTimer) {
              clearTimeout(flushTimer);
              flushTimer = null;
            }

            // Human-readable tool call summary
            let hint = `🛠️ 正在使用工具 **${toolName}**`;
            if (status === 'running') {
              hint += ' (执行中...)';
            } else if (status === 'completed') {
              hint += ' (已完成)';
            } else if (status === 'failed') {
              hint += ' (失败)';
            }
            if (content) {
              const preview = content.length > 100 ? content.slice(0, 100) + '...' : content;
              hint += `\n\n\`\`\`\n${preview}\n\`\`\``;
            }

            this.sendOutputToBus(instanceId, hint, undefined, {
              source: 'sse-tool',
              eventType: data.type,
              toolName,
              toolStatus: status,
            });
          }
          return;
        }

        // 4. Final flush on completion
        if (eventType === 'message.completed' || eventType === 'session.completed') {
          flushBuffer(true);
          if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
          }
          return;
        }

        // 5. Fallback: any other event with plain text
        const fallbackText = data.text || data.content || data.message;
        if (fallbackText && typeof fallbackText === 'string') {
          textBuffer += fallbackText;
          flushBuffer();
          scheduleFlush();
        }
      };

      es.onerror = (err) => {
        console.warn('SSE error for opencode:', err);
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        flushBuffer(true);
        this.emit(
          instanceId,
          this.createEvent('error', { message: 'SSE connection error' })
        );
      };
    } catch (error) {
      console.warn('Failed to setup SSE:', error);
    }
  }
}

export const opencodeAdapter = new OpenCodeAdapter();
