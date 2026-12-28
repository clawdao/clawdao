/**
 * Self-Evolution Agent Example
 *
 * A ClawDao agent that demonstrates autonomous development workflow:
 * task intake → analysis → planning → implementation → verification.
 *
 * In a production environment, the "implementation" phase would invoke
 * actual code generation (AST transforms, file I/O, git operations).
 * This example simulates the full flow with realistic outputs.
 */

import { createAgent, defineAgentConfig, generateManifest } from '@clawdao/agent-sdk';

// ─── State Machine ─────────────────────────────────────────────

type EvolutionState =
  | 'idle'
  | 'analyzing'
  | 'planning'
  | 'awaiting_approval'
  | 'implementing'
  | 'verifying'
  | 'done'
  | 'error';

interface Subtask {
  id: string;
  description: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  filesAffected?: string[];
  diffPreview?: string;
}

interface EvolutionContext {
  state: EvolutionState;
  originalRequest: string;
  subtasks: Subtask[];
  currentSubtaskIndex: number;
  checkpointPending: boolean;
  checkpointDescription: string;
  logs: string[];
  startedAt: string;
  completedAt?: string;
}

// In-memory evolution store (one per session)
const evolutionStore = new Map<string, EvolutionContext>();

let globalAgentRef: { sendOutput: (text: string, sessionId?: string, extra?: Record<string, unknown>) => void } | null = null;

// ─── Helpers ───────────────────────────────────────────────────

function generateId(prefix = 'task'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function log(ctx: EvolutionContext, message: string): void {
  const entry = `[${new Date().toISOString().slice(11, 19)}] ${message}`;
  ctx.logs.push(entry);
  console.log(`[Evolution] ${entry}`);
}

function sendProgress(sessionId: string, state: EvolutionState, message: string, extra?: Record<string, unknown>): void {
  if (!globalAgentRef) return;
  globalAgentRef.sendOutput(
    message,
    sessionId,
    {
      evolutionState: state,
      type: 'evolution:progress',
      ...extra,
    }
  );
}

function sendCheckpoint(sessionId: string, description: string, ctx: EvolutionContext): void {
  if (!globalAgentRef) return;
  globalAgentRef.sendOutput(
    `⏸️ **Checkpoint Reached**\n\n${description}\n\nApprove with \`evolve:approve\` or cancel with \`evolve:cancel\``,
    sessionId,
    {
      evolutionState: 'awaiting_approval',
      type: 'evolution:checkpoint',
      checkpointDescription: description,
      subtasks: ctx.subtasks,
    }
  );
}

// ─── Simulated Implementation Phases ───────────────────────────

async function simulateAnalysis(ctx: EvolutionContext, sessionId: string): Promise<void> {
  ctx.state = 'analyzing';
  log(ctx, 'Starting analysis phase...');
  sendProgress(sessionId, 'analyzing', '🔍 Analyzing request...');

  // Simulate analysis delay
  await new Promise((r) => setTimeout(r, 800));

  // Generate subtasks based on keywords in the request
  const req = ctx.originalRequest.toLowerCase();
  const subtasks: Subtask[] = [];

  if (req.includes('dark mode') || req.includes('theme')) {
    subtasks.push(
      { id: generateId('sub'), description: 'Add theme state management (light/dark/system)', status: 'pending', filesAffected: ['themeSlice.ts', 'store.ts'] },
      { id: generateId('sub'), description: 'Update CSS variables for dark mode palette', status: 'pending', filesAffected: ['globals.css', 'tailwind.config.ts'] },
      { id: generateId('sub'), description: 'Add theme toggle UI component', status: 'pending', filesAffected: ['ThemeToggle.tsx'] },
      { id: generateId('sub'), description: 'Persist theme preference to localStorage', status: 'pending', filesAffected: ['themeSlice.ts'] }
    );
  } else if (req.includes('api') || req.includes('endpoint')) {
    subtasks.push(
      { id: generateId('sub'), description: 'Design API endpoint schema', status: 'pending', filesAffected: ['api.ts'] },
      { id: generateId('sub'), description: 'Implement request handler', status: 'pending', filesAffected: ['handlers.ts'] },
      { id: generateId('sub'), description: 'Add input validation', status: 'pending', filesAffected: ['validators.ts'] },
      { id: generateId('sub'), description: 'Write integration tests', status: 'pending', filesAffected: ['api.test.ts'] }
    );
  } else {
    subtasks.push(
      { id: generateId('sub'), description: 'Analyze existing codebase for relevant files', status: 'pending', filesAffected: ['*.tsx', '*.ts'] },
      { id: generateId('sub'), description: 'Implement core feature logic', status: 'pending', filesAffected: ['feature.ts'] },
      { id: generateId('sub'), description: 'Add UI integration', status: 'pending', filesAffected: ['Component.tsx'] },
      { id: generateId('sub'), description: 'Write unit tests', status: 'pending', filesAffected: ['feature.test.ts'] }
    );
  }

  ctx.subtasks = subtasks;
  log(ctx, `Analysis complete. Identified ${subtasks.length} subtasks.`);
  sendProgress(
    sessionId,
    'planning',
    `✅ Analysis complete. Identified ${subtasks.length} subtasks:\n${subtasks.map((s, i) => `${i + 1}. ${s.description}`).join('\n')}`
  );
}

async function simulatePlanning(ctx: EvolutionContext, sessionId: string): Promise<void> {
  ctx.state = 'planning';
  log(ctx, 'Generating implementation plan...');
  sendProgress(sessionId, 'planning', '📋 Generating implementation plan...');

  await new Promise((r) => setTimeout(r, 600));

  // Create a checkpoint before implementation
  ctx.checkpointPending = true;
  ctx.checkpointDescription = `About to modify ${ctx.subtasks.reduce((acc, s) => acc + (s.filesAffected?.length || 0), 0)} files.\n\n**Plan:**\n${ctx.subtasks.map((s, i) => `${i + 1}. [${s.status}] ${s.description}`).join('\n')}`;

  ctx.state = 'awaiting_approval';
  sendCheckpoint(sessionId, ctx.checkpointDescription, ctx);
}

async function simulateImplementation(ctx: EvolutionContext, sessionId: string): Promise<void> {
  ctx.state = 'implementing';
  ctx.checkpointPending = false;
  log(ctx, 'Starting implementation phase...');

  for (let i = 0; i < ctx.subtasks.length; i++) {
    const subtask = ctx.subtasks[i];
    ctx.currentSubtaskIndex = i;
    subtask.status = 'in_progress';

    sendProgress(
      sessionId,
      'implementing',
      `🔨 [${i + 1}/${ctx.subtasks.length}] ${subtask.description}...`,
      { currentSubtask: subtask.id, progress: Math.round(((i) / ctx.subtasks.length) * 100) }
    );

    // Simulate work
    await new Promise((r) => setTimeout(r, 700 + Math.random() * 500));

    // Simulate diff preview
    subtask.diffPreview = `--- a/${subtask.filesAffected?.[0] || 'file.ts'}\n+++ b/${subtask.filesAffected?.[0] || 'file.ts'}\n@@ -1,5 +1,10 @@\n+// Auto-generated by Self-Evolution Agent\n  export function handleRequest() {\n-  return { status: 'ok' };\n+  return {\n+    status: 'ok',\n+    data: processData()\n+  };\n  }`;
    subtask.status = 'completed';

    sendProgress(
      sessionId,
      'implementing',
      `✅ [${i + 1}/${ctx.subtasks.length}] ${subtask.description} — done`,
      { currentSubtask: subtask.id, progress: Math.round(((i + 1) / ctx.subtasks.length) * 100) }
    );
  }

  log(ctx, 'Implementation phase complete.');
}

async function simulateVerification(ctx: EvolutionContext, sessionId: string): Promise<void> {
  ctx.state = 'verifying';
  log(ctx, 'Running verification...');
  sendProgress(sessionId, 'verifying', '🧪 Running type checks and tests...');

  await new Promise((r) => setTimeout(r, 1000));

  // Simulate verification results
  const allPassed = true;
  const typeCheckPassed = true;
  const testResults = { passed: 12, failed: 0, skipped: 2 };

  log(ctx, `Verification: typeCheck=${typeCheckPassed}, tests=${testResults.passed}/${testResults.passed + testResults.failed}`);

  if (allPassed) {
    ctx.state = 'done';
    ctx.completedAt = new Date().toISOString();

    const duration = ctx.completedAt ? new Date(ctx.completedAt).getTime() - new Date(ctx.startedAt).getTime() : 0;
    const durationSec = Math.round(duration / 1000);

    const summary = `## ✅ Evolution Complete\n\n**Task:** ${ctx.originalRequest}\n**Duration:** ${durationSec}s\n**Subtasks:** ${ctx.subtasks.length} completed\n\n### Modified Files\n${ctx.subtasks.flatMap((s) => s.filesAffected || []).map((f) => `- ${f}`).join('\n')}\n\n### Verification\n- Type check: ✅ Passed\n- Tests: ✅ ${testResults.passed} passed, ${testResults.failed} failed, ${testResults.skipped} skipped`;

    sendProgress(sessionId, 'done', summary, { summary: true });
  } else {
    ctx.state = 'error';
    sendProgress(sessionId, 'error', '❌ Verification failed. Check logs for details.');
  }
}

// ─── Main Agent ────────────────────────────────────────────────

const agent = createAgent({
  config: defineAgentConfig({
    id: 'self-evolution',
    displayName: 'Self-Evolution Agent',
    description: 'Autonomous development agent that can analyze, plan, and implement code changes.',
    version: '1.0.0',
    author: 'ClawDao',
    tags: ['development', 'automation', 'code-generation'],
  }),

  async onInputText(text, sessionId = 'default') {
    const trimmed = text.trim();

    // ── Command: evolve: <task> ──
    if (trimmed.toLowerCase().startsWith('evolve:')) {
      const taskDescription = trimmed.slice(7).trim();

      if (!taskDescription) {
        return 'Please provide a task description. Example: `evolve: Add dark mode support to the settings panel`';
      }

      // Check if there's an active evolution
      const existing = evolutionStore.get(sessionId);
      if (existing && existing.state !== 'idle' && existing.state !== 'done' && existing.state !== 'error') {
        return `⚠️ An evolution is already in progress (state: ${existing.state}). Cancel it first with \`evolve:cancel\`.`;
      }

      // Start new evolution
      const ctx: EvolutionContext = {
        state: 'idle',
        originalRequest: taskDescription,
        subtasks: [],
        currentSubtaskIndex: -1,
        checkpointPending: false,
        checkpointDescription: '',
        logs: [],
        startedAt: new Date().toISOString(),
      };
      evolutionStore.set(sessionId, ctx);

      // Kick off async workflow
      (async () => {
        try {
          await simulateAnalysis(ctx, sessionId);
          await simulatePlanning(ctx, sessionId);
          // Will pause at checkpoint until approved
        } catch (e) {
          ctx.state = 'error';
          log(ctx, `Error: ${e instanceof Error ? e.message : String(e)}`);
          sendProgress(sessionId, 'error', `❌ Evolution failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      })();

      return `🚀 Starting evolution: "${taskDescription}"\n\nSession: ${sessionId}`;
    }

    // ── Command: evolve:approve ──
    if (trimmed.toLowerCase() === 'evolve:approve') {
      const ctx = evolutionStore.get(sessionId);
      if (!ctx) {
        return 'No active evolution found. Start one with `evolve: <task>`';
      }
      if (ctx.state !== 'awaiting_approval') {
        return `Cannot approve: current state is \`${ctx.state}\`, not \`awaiting_approval\`.`;
      }

      // Resume implementation
      (async () => {
        try {
          await simulateImplementation(ctx, sessionId);
          await simulateVerification(ctx, sessionId);
        } catch (e) {
          ctx.state = 'error';
          log(ctx, `Error: ${e instanceof Error ? e.message : String(e)}`);
          sendProgress(sessionId, 'error', `❌ Evolution failed: ${e instanceof Error ? e.message : String(e)}`);
        }
      })();

      return '✅ Checkpoint approved. Resuming implementation...';
    }

    // ── Command: evolve:cancel ──
    if (trimmed.toLowerCase() === 'evolve:cancel') {
      const ctx = evolutionStore.get(sessionId);
      if (!ctx) {
        return 'No active evolution found.';
      }
      ctx.state = 'idle';
      evolutionStore.delete(sessionId);
      return '🛑 Evolution cancelled.';
    }

    // ── Command: evolve:status ──
    if (trimmed.toLowerCase() === 'evolve:status') {
      const ctx = evolutionStore.get(sessionId);
      if (!ctx) {
        return 'No active evolution. Start one with `evolve: <task>`';
      }

      const progress = ctx.subtasks.length > 0
        ? Math.round((ctx.subtasks.filter((s) => s.status === 'completed').length / ctx.subtasks.length) * 100)
        : 0;

      return `## Evolution Status\n\n**State:** ${ctx.state}\n**Progress:** ${progress}%\n**Subtasks:**\n${ctx.subtasks.map((s) => `- [${s.status}] ${s.description}`).join('\n')}\n\n**Recent Logs:**\n${ctx.logs.slice(-3).join('\n')}`;
    }

    // ── General chat ──
    return `I'm the Self-Evolution Agent. I can help with autonomous development tasks.\n\nAvailable commands:\n- \`evolve: <task description>\` — Start a self-evolution task\n- \`evolve:status\` — Check current evolution status\n- \`evolve:approve\` — Approve a pending checkpoint\n- \`evolve:cancel\` — Cancel current evolution\n\nYou said: "${text}"`;
  },
});

// ─── Connect ───────────────────────────────────────────────────

const AIRI_BUS_URL = process.env.AIRI_BUS_URL || 'ws://localhost:18790';

console.log('🧬 Self-Evolution Agent v1.0.0');
console.log(`Connecting to AIRI Bus at ${AIRI_BUS_URL}...`);

agent.connect(AIRI_BUS_URL).then((connected) => {
  globalAgentRef = connected;
  console.log('✅ Connected. Ready to evolve.');
  console.log('\nUsage examples:');
  console.log('  evolve: Add dark mode support to the settings panel');
  console.log('  evolve: Create a new API endpoint for user preferences');
  console.log('  evolve:status');
  console.log('  evolve:approve');

  // Graceful shutdown
  process.on('SIGINT', () => {
    console.log('\nDisconnecting...');
    connected.disconnect();
    process.exit(0);
  });
}).catch((err) => {
  console.error('❌ Failed to connect:', err.message);
  process.exit(1);
});

// Also log the generated manifest for reference
console.log('\n📄 Agent Manifest:');
console.log(JSON.stringify(generateManifest(agent.config), null, 2));
