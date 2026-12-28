/**
 * Adapter Template — implement AdapterContract for a new agent.
 *
 * Copy this file to `./{name}-adapter.ts` and fill in the TODOs below.
 * Then register the adapter in `agentRuntime.ts` and create compliance tests
 * using the test kit at `./__tests__/adapter-contract-testkit.ts`.
 *
 * @see docs/adapter-development-guide.md for detailed instructions.
 */

import { BaseAgentAdapter } from './base';
import { extractTaskMessage } from '@clawdao/shared-utils';
import type { AgentInstance, Task, TaskResult } from '@clawdao/shared-types';

// -----------------------------------------------------------------------
// Config — define adapter-specific configuration
// -----------------------------------------------------------------------

// TODO: Replace with your adapter's config interface
export interface MyAdapterConfig {
  // e.g., baseUrl?: string;
  // e.g., apiKey?: string;
  // e.g., command?: string;
}

// -----------------------------------------------------------------------
// Adapter Class
// -----------------------------------------------------------------------

export class MyAdapter extends BaseAgentAdapter {
  // ── Identity ───────────────────────────────────────────────────────────

  readonly type = 'my-adapter'; // TODO: unique identifier
  readonly config = {
    id: 'my-adapter',     // TODO: same as type (used as AgentRuntime map key)
    name: 'my-adapter',   // TODO: kebab-case name
    displayName: 'My Adapter', // TODO: user-facing name
    description: 'Description of what this agent does.',
    icon: '',                   // TODO: optional icon URL
    version: '1.0.0',
    author: 'ClawDao',          // TODO: your name or team
    tags: ['my-adapter'],       // TODO: relevant tags
  };

  // ── Runtime State ──────────────────────────────────────────────────────

  // TODO: Add any adapter-specific state:
  // private client: MyClient | null = null;

  // ── Lifecycle: detect ──────────────────────────────────────────────────

  /**
   * Check whether this agent is available on the system.
   *
   * Contract:
   *  - Never throws (return false on any error).
   *  - Pre-condition: safe to call at any time.
   *  - Post-condition: returns true if agent is available.
   */
  async detect(): Promise<boolean> {
    // TODO: implement — e.g.:
    //   try {
    //     return await invoke<boolean>('detect_agent', { command: 'my-agent' });
    //   } catch { return false; }
    return false;
  }

  // ── Lifecycle: install ─────────────────────────────────────────────────

  /**
   * Install the agent on this system.
   *
   * Contract:
   *  - Returns { success: true } on successful install.
   *  - For manual-install agents (no auto-install), returns
   *    { success: false, output: 'instructions for the user' }.
   *  - Pre-condition: detect() returned false (or safe to call regardless).
   *  - Post-condition: detect() returns true after successful install.
   */
  async install(): Promise<{ success: boolean; output: string }> {
    // TODO: implement — e.g.:
    //   try {
    //     const result = await invoke('install_agent_runtime', { req: { agentType: 'my-adapter' } });
    //     return { success: result.success, output: result.output };
    //   } catch (e) {
    //     return { success: false, output: String(e) };
    //   }
    return {
      success: false,
      output: 'Installation not implemented.',
    };
  }

  // ── Lifecycle: start ───────────────────────────────────────────────────

  /**
   * Start the agent (spawn process, connect to service, etc.).
   *
   * Contract:
   *  - Pre-condition: detect() returned true, or install() succeeded.
   *  - Post-condition: Returns AgentInstance with status 'running' or 'starting'.
   *  - On failure: throws Error with user-facing message.
   *  - SHOULD register with the module bus on success (see registerWithBusStandard).
   *  - SHOULD be idempotent (return existing instance if already running).
   *
   * @param config.id - The instance ID (passed by AgentRuntime).
   * @param config    - Additional adapter-specific config.
   */
  async start(config: Record<string, unknown>): Promise<AgentInstance> {
    const id = config.id as string;

    // TODO: implement — e.g.:
    // 1. Detect / install if needed
    // 2. Spawn process or connect to service
    // 3. Create AgentInstance
    // 4. Store in this.instances
    // 5. Register with bus (graceful degradation on failure)

    const instance: AgentInstance = {
      id,
      agentType: this.type,
      status: 'running',
      config: { ...config },
    };

    this.instances.set(id, instance);

    // Register with the module bus (graceful on failure — adapter still works)
    try {
      await this.registerWithBus(
        id,
        `${this.type}-${id}`,
        ['input:text', 'output:gen-ai:chat:message'],
        18790,
      );
      this.registerBusConsumer(id, 'input:text', 'consumer');
    } catch (e) {
      console.warn(`[${this.type}] Bus registration failed (non-fatal):`, e);
      // Optionally mark instance status:
      // instance.status = 'error';
    }

    return instance;
  }

  // ── Lifecycle: stop ────────────────────────────────────────────────────

  /**
   * Stop the agent and clean up all resources.
   *
   * Contract:
   *  - MUST clean up: bus WebSocket, OS processes, SSE EventSource, timers.
   *  - MUST call unregisterFromBus() before cleanup.
   *  - Idempotent: safe to call on non-existent instanceId.
   *  - Pre-condition: start() was called.
   *  - Post-condition: instance map entry removed, process killed, bus disconnected.
   */
  async stop(instanceId: string): Promise<void> {
    // 1. Unregister from bus (sends de-announce, closes WS, stops heartbeat)
    this.unregisterFromBus(instanceId);

    // 2. Clean up adapter-specific resources
    // TODO: implement — e.g.:
    // - Kill spawned process
    // - Close HTTP connections
    // - Close SSE EventSource (remove from this.eventSourceMap)
    // - Clear caches

    // 3. Update instance status
    const instance = this.instances.get(instanceId);
    if (instance) {
      instance.status = 'stopped';
    }
  }

  // ── Execution: execute (CEO Task Queue Path) ───────────────────────────

  /**
   * Execute a task via the CEO task queue.
   *
   * This path is used when the CEO Scheduler dispatches tasks to this agent.
   * It receives a structured Task object and returns a TaskResult.
   *
   * Contract:
   *  - NEVER throws — return TaskResult with error on failure.
   *  - Error returns SHOULD include AppError.code in data.code.
   *  - Pre-condition: Agent instance is running (call start() first).
   *  - Post-condition: Returns TaskResult with success/error status.
   *
   * @see onInputText for the bus-driven execution path.
   */
  async execute(_instanceId: string, task: Task): Promise<TaskResult> {
    // Extract message from task payload
    const message = extractTaskMessage(task);
    if (!message) {
      const err = `[${this.type}] Task message is empty or invalid.`;
      console.error(err, 'Task payload keys:', Object.keys(task.payload));
      return {
        taskId: task.id,
        success: false,
        error: err,
        data: { text: err },
      };
    }

    // TODO: implement core execution logic

    // The simplest approach: delegate to onInputText
    // const payload = task.payload as Record<string, unknown>;
    // const history = payload.history as Array<...> | undefined;
    // const responseText = await this.onInputText(instanceId, message, task.id, true, history);
    // return {
    //   taskId: task.id,
    //   success: true,
    //   data: { text: responseText },
    // };

    return {
      taskId: task.id,
      success: true,
      data: { text: 'Not yet implemented.' },
    };
  }

  // ── Execution: onInputText (Bus-Driven Path) ───────────────────────────

  /**
   * Handle input:text events from the ClawDao Module Bus.
   *
   * This path is used when messages arrive via the module bus (real-time chat).
   * The response is automatically sent back to the bus via sendOutputToBus.
   *
   * For direct invocation mode (execute → onInputText), return the response
   * text; the caller handles bus routing.
   *
   * @param skipBus - When true, do NOT send output to bus (caller handles it).
   * @param history - Previous conversation context (name-prefixed lines).
   */
  protected async onInputText(
    instanceId: string,
    text: string,
    sessionId?: string,
    skipBus?: boolean,
    _history?: Array<{ role: string; content: string; agentName?: string }>,
  ): Promise<string> {
    // TODO: implement — e.g.:
    // 1. Validate input
    // 2. Inject history context if provided
    // 3. Call agent API / CLI
    // 4. Send output to bus (unless skipBus)
    // 5. Return response text

    // History injection pattern (use when context matters):
    // let message = text;
    // if (history && history.length > 0) {
    //   const contextLines = history
    //     .map((h) => `${h.agentName || (h.role === 'user' ? 'User' : 'Assistant')}: ${h.content}`)
    //     .join('\n');
    //   message = `[Conversation Context]\n${contextLines}\n\n[Current Task]\n${text}`;
    // }

    const responseText = `Echo from ${this.type}: ${text}`;

    if (!skipBus) {
      this.sendOutputToBus(instanceId, responseText, sessionId);
    }

    return responseText;
  }
}

// ── Singleton Export ─────────────────────────────────────────────────────

export const myAdapter = new MyAdapter();
