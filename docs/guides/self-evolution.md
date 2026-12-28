# Self-Evolution Development Guide

> **Version:** v1.0.0  
> **Scope:** Phase 5 (v1.1.0) autonomous development capabilities  
> **Prerequisite:** `@clawdao/agent-sdk` v0.1.0+

## Overview

Self-evolution is ClawDao's autonomous development capability that enables agents to:

1. **Understand** requirements from natural language
2. **Analyze** the existing codebase context
3. **Plan** implementation steps with checkpoints
4. **Implement** code changes (AST transforms, file generation)
5. **Verify** changes with type checking and tests
6. **Report** results with human-in-the-loop review

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    Self-Evolution Agent                      │
├─────────────────────────────────────────────────────────────┤
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌──────────┐   │
│  │  Intake  │→ │ Analysis │→ │ Planning │→ │Approval? │   │
│  └──────────┘  └──────────┘  └──────────┘  └────┬─────┘   │
│                                                  │ Yes     │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐       ▼         │
│  │  Report  │← │ Verify   │← │Implement │← ┌─────────┐   │
│  └──────────┘  └──────────┘  └──────────┘   │Execute  │   │
│                                             └─────────┘   │
└─────────────────────────────────────────────────────────────┘
         ↑↓ Module Bus Protocol
┌─────────────────────────────────────────────────────────────┐
│                    ClawDao Desktop                           │
│         (Human review, approval, cancellation)               │
└─────────────────────────────────────────────────────────────┘
```

## Getting Started

### 1. Install the SDK

```bash
npm install @clawdao/agent-sdk
```

### 2. Create a Self-Evolution Agent

```typescript
import { createAgent, defineAgentConfig } from '@clawdao/agent-sdk';

const agent = createAgent({
  config: defineAgentConfig({
    id: 'my-evolution-agent',
    displayName: 'My Evolution Agent',
    description: 'Autonomous development agent',
  }),

  async onInputText(text, sessionId) {
    if (text.startsWith('evolve:')) {
      // Start evolution workflow
      const task = text.slice(7).trim();
      return startEvolution(task, sessionId);
    }
    // ... handle other commands
  },
});

await agent.connect('ws://localhost:18790');
```

### 3. Define the State Machine

```typescript
type EvolutionState =
  | 'idle'
  | 'analyzing'
  | 'planning'
  | 'awaiting_approval'
  | 'implementing'
  | 'verifying'
  | 'done'
  | 'error';
```

Store evolution context per session:

```typescript
interface EvolutionContext {
  state: EvolutionState;
  originalRequest: string;
  subtasks: Subtask[];
  checkpointPending: boolean;
  logs: string[];
  // ...
}

const store = new Map<string, EvolutionContext>();
```

### 4. Implement Workflow Phases

#### Phase 1: Analysis

Parse the user's request and identify affected components:

```typescript
async function analyze(ctx: EvolutionContext, sessionId: string) {
  ctx.state = 'analyzing';

  // 1. Parse intent (keyword matching or LLM classification)
  // 2. Identify relevant files (AST scan, grep, or file tree analysis)
  // 3. Generate subtasks

  ctx.subtasks = [
    { id: '1', description: 'Update state management', status: 'pending', filesAffected: ['store.ts'] },
    { id: '2', description: 'Add UI components', status: 'pending', filesAffected: ['Component.tsx'] },
  ];
}
```

#### Phase 2: Planning

Generate an implementation plan and create a checkpoint:

```typescript
async function plan(ctx: EvolutionContext, sessionId: string) {
  ctx.state = 'planning';

  // Generate plan summary
  const plan = ctx.subtasks.map((s, i) => `${i + 1}. ${s.description}`).join('\n');

  // Require approval before destructive changes
  ctx.checkpointPending = true;
  sendCheckpoint(sessionId, `Plan:\n${plan}\n\nApprove to proceed?`);
}
```

#### Phase 3: Implementation (Post-Approval)

Execute code changes:

```typescript
async function implement(ctx: EvolutionContext, sessionId: string) {
  ctx.state = 'implementing';

  for (const subtask of ctx.subtasks) {
    subtask.status = 'in_progress';

    // Actual implementation:
    // 1. Read source files
    // 2. Apply AST transforms or string replacements
    // 3. Write modified files
    // 4. Generate git diff

    await applyCodeChange(subtask);
    subtask.status = 'completed';
  }
}
```

#### Phase 4: Verification

Run automated checks:

```typescript
async function verify(ctx: EvolutionContext, sessionId: string) {
  ctx.state = 'verifying';

  // 1. Type check: `tsc --noEmit`
  // 2. Lint: `eslint`
  // 3. Tests: `vitest run` or `jest`
  // 4. Build: `vite build`

  const results = await runChecks();

  if (results.allPassed) {
    ctx.state = 'done';
  } else {
    ctx.state = 'error';
    // Optionally: auto-fix or report for manual fix
  }
}
```

### 5. Checkpoint System

The checkpoint system ensures **human-in-the-loop** approval for safety:

```typescript
function sendCheckpoint(sessionId: string, description: string) {
  agent.sendOutput(
    `⏸️ Checkpoint: ${description}`,
    sessionId,
    { type: 'evolution:checkpoint', requiresApproval: true }
  );
}

// User responds with `evolve:approve`
if (text === 'evolve:approve') {
  ctx.checkpointPending = false;
  await implement(ctx, sessionId);
}
```

**Best practices for checkpoints:**
- Create checkpoints before file modifications
- Show diff previews at checkpoints
- Allow cancellation at any checkpoint
- Log all decisions for audit trail

### 6. Progress Reporting

Stream progress to the frontend via the Module Bus:

```typescript
function sendProgress(sessionId: string, state: EvolutionState, message: string, extra?: object) {
  agent.sendOutput(message, sessionId, {
    evolutionState: state,
    type: 'evolution:progress',
    ...extra,
  });
}
```

The frontend can render a progress bar, subtask list, or live log view based on these events.

## Integration with ClawDao Desktop

### Frontend Components

To integrate self-evolution in the ClawDao desktop app:

1. **EvolutionPanel**: Display active evolution state, subtasks, and logs
2. **CheckpointModal**: Prompt user for approval when `evolution:checkpoint` events arrive
3. **DiffViewer**: Show file diffs before/after implementation

### Redux Integration

```typescript
// store/evolutionSlice.ts
import { createSlice } from '@reduxjs/toolkit';

const evolutionSlice = createSlice({
  name: 'evolution',
  initialState: {
    active: false,
    state: 'idle' as EvolutionState,
    subtasks: [],
    logs: [],
    checkpointPending: false,
  },
  reducers: {
    setEvolutionState: (state, action) => {
      state.state = action.payload;
      state.active = action.payload !== 'idle' && action.payload !== 'done';
    },
    addLog: (state, action) => {
      state.logs.push(action.payload);
    },
    setCheckpoint: (state, action) => {
      state.checkpointPending = action.payload.pending;
    },
  },
});
```

## Safety Guardrails

1. **Git Integration**: Always commit before evolution, allow rollback
2. **Sandbox Mode**: Run verification in isolated environment first
3. **Approval Gates**: Require human approval for:
   - File deletions
   - Dependency changes
   - Configuration modifications
   - Changes > 500 lines
4. **Audit Logging**: Record all evolution attempts, approvals, and results
5. **Rate Limiting**: Limit evolution frequency per session

## Advanced: LLM-Powered Evolution

For production-grade self-evolution, replace keyword-based analysis with LLM calls:

```typescript
async function analyzeWithLLM(request: string): Promise<Subtask[]> {
  const response = await llm.chat({
    system: 'You are a software architect. Break down tasks into subtasks.',
    messages: [{ role: 'user', content: `Task: ${request}\n\nBreak this into 3-5 subtasks.` }],
  });

  // Parse LLM response into structured subtasks
  return parseSubtasks(response.text);
}
```

## Example: Complete Agent

See `packages/agent-sdk/examples/self-evolution/` for a fully working example that:
- Handles `evolve:`, `evolve:approve`, `evolve:cancel`, `evolve:status` commands
- Simulates analysis, planning, implementation, and verification phases
- Streams progress via the Module Bus protocol
- Includes checkpoint approval workflow

## Roadmap

| Phase | Capability | Status |
|-------|-----------|--------|
| v1.0 | State machine + checkpoint workflow | ✅ Implemented |
| v1.1 | AST-based code analysis | 🔄 Planned |
| v1.2 | LLM-powered code generation | 🔄 Planned |
| v1.3 | Automatic test generation | 🔄 Planned |
| v1.4 | Git integration (auto-commit/rollback) | 🔄 Planned |
| v1.5 | Multi-file refactoring | 🔄 Planned |
