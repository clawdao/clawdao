# Self-Evolution Agent Example

Demonstrates how to create a **self-evolution capable agent** using `@clawdao/agent-sdk`.

This agent can:
- Receive development tasks via natural language
- Break down tasks into subtasks
- Execute a structured workflow (analyze → plan → implement → verify)
- Report progress and request human review at checkpoints

## Features

- **Task Breakdown**: Parses user requests into actionable subtasks
- **State Machine**: Tracks evolution state (idle → analyzing → planning → implementing → verifying → done)
- **Checkpoint System**: Pauses for human approval before destructive changes
- **Progress Reporting**: Streams progress updates via the module bus

## Run

```bash
npm install
npm start
```

## Workflow

```
User Input: "Add dark mode support to the settings panel"
     │
     ▼
┌─────────────┐
│  Analyzing  │ ──► "Identified 3 files to modify"
└─────────────┘
     │
     ▼
┌─────────────┐
│  Planning   │ ──► "Proposed plan: 1) Add theme state 2) Update CSS 3) Persist preference"
└─────────────┘
     │
     ▼
┌─────────────┐
│Implementing │ ──► "Modified: SettingsPanel/index.tsx (+15 lines)"
└─────────────┘
     │
     ▼
┌─────────────┐
│  Verifying  │ ──► "Type check passed, no regressions detected"
└─────────────┘
     │
     ▼
┌─────────────┐
│    Done     │ ──► "Task complete. Summary: ..."
└─────────────┘
```

## Commands

- `evolve: <task description>` — Start a self-evolution task
- `evolve:status` — Check current evolution state
- `evolve:approve` — Approve pending checkpoint
- `evolve:cancel` — Cancel current evolution
