---
name: clawdao-project-planning-orchestrator
description: 'Turn a complex repository or docs space into a stable planning pipeline: architecture breakdown, bounded research, executable task list, and reusable execution skill. Use for multi-module, multi-version, multi-team projects when one prompt should produce a full planning stack.'
argument-hint: 'Describe the source docs or folders, target scope, output folder, known constraints, and whether you want only planning artifacts or planning plus an execution skill.'
user-invocable: true
disable-model-invocation: false
---

# ClawDao Project Planning Orchestrator

## Purpose

Use this skill when a project is already large, layered, or historically complex, and you need one planning pass to produce a coherent result instead of scattered notes.

This skill is designed to take a repository or docs area through four linked stages:

1. architecture breakdown
2. research processing
3. task-list decomposition
4. execution-skill handoff

The goal is not to generate vague plans. The goal is to produce a bounded, reusable planning system that protects the core architecture, clarifies version or scope boundaries, and turns design intent into verifiable work packages.

## When To Use

- The repository has multiple products, modules, runtimes, teams, or release lines.
- There are many docs, but no single trustworthy execution path.
- A new version or initiative must continue an existing architecture instead of starting a parallel track.
- The request includes terms like roadmap, planning, decomposition, implementation plan, checklist, task breakdown, or continue refining a version plan.
- You need a one-shot planning command that creates consistent artifacts for later execution.

## Required Inputs

- Source scope:
  - one or more docs folders, roadmap files, design docs, ADRs, backlog items, or code areas
- Planning target:
  - initiative name, release name, or theme name
- Boundary statement:
  - goals, non-goals, frozen constraints, existing invariants, and explicit out-of-scope items
- Output root:
  - where planning artifacts should be written
- Requested deliverables:
  - planning only
  - planning plus reusable execution skill

## One-Command Invocation

Use a single prompt in this shape:

Plan this project from [source scope]. Produce a bounded architecture breakdown, research findings, executable task list, and reusable execution skill under [output root]. Preserve current core architecture, separate completed vs partial vs not-started work, freeze shared interfaces first, and explicitly defer oversized scope instead of silently mixing it into the current phase.

## Core Operating Rules

1. Read first, decompose second, write third.
2. Never let the plan drift away from the current architectural center.
3. Preserve continuity between previous phases and the new phase.
4. Separate what is already implemented from what is only designed.
5. Freeze shared identifiers, contracts, and boundaries before parallel work begins.
6. Split oversized scope into future phases instead of hiding it inside the current version.
7. Each work package must have a clear seam, owner type, upstream dependency, downstream impact, and completion definition.
8. Research must tighten the plan, not widen it indefinitely.
9. The final output must be directly executable by humans or agents.

## What This Skill Produces

Unless the user asks for a different structure, create the following planning stack under a dedicated folder:

1. 00-scope-and-guardrails.md
2. 01-architecture-breakdown.md
3. 02-research-findings.md
4. 03-task-list.md
5. 04-execution-skill.md or .github/skills/[initiative-slug]/SKILL.md
6. ai-fullstack-task-cards.md when the initiative needs one-line AI execution
7. ai-task-card-status-board.md when the initiative needs multi-agent dispatch visibility

If a repository already has a versioned or established naming convention, reuse it. Do not create a new convention without reason.

## Procedure

### Stage 1: Scope And Guardrails

1. Read the roadmap, architecture docs, ADRs, release notes, existing task lists, and the most relevant code seams.
2. Identify the architectural center:
   - primary runtime or kernel
   - major planes or layers
   - product shell or delivery layer
   - extension, memory, integration, or workflow boundaries
3. Write a short scope-and-guardrails artifact that freezes:
   - current initiative name
   - in-scope outcomes
   - non-goals
   - inherited constraints
   - assumptions that must be validated
4. If the requested scope tries to merge multiple phases, split them explicitly.

### Stage 2: Architecture Breakdown

1. Break the current system into major layers or surfaces.
2. For each layer, record:
   - purpose
   - stable contracts
   - current implementation anchors
   - known duplication or confusion
   - what must remain unchanged during this planning cycle
3. Distinguish clearly between:
   - structural core
   - product presentation layer
   - integration adapters
   - execution or workflow orchestration
4. If the project already has version history, explain how the next phase continues it instead of replacing it.

### Stage 3: Research Processing

Research is not a dumping ground. It exists to remove ambiguity.

1. Audit the codebase to validate whether the design intent already exists, partially exists, or is absent.
2. Compare neighboring modules, sibling products, or external references only when they help answer one of these questions:
   - what can be reused directly
   - what can only be adapted by pattern
   - what must not be copied because the runtime, data model, or dependency graph is incompatible
3. Convert raw findings into decision-ready conclusions:
   - reuse directly
   - adapt with an adapter layer
   - defer to later phase
   - reject as out of scope
4. Record boundary findings explicitly. Examples:
   - do not create a second runtime
   - do not collapse memory and product shell into one mixed package
   - do not mark design intent as implemented
   - do not widen the release because adjacent opportunities look attractive

### Stage 4: Task-List Decomposition

Create work packages only when they have a real execution seam.

Each work package must include:

1. purpose
2. owner type
3. upstream dependencies
4. downstream impact
5. frozen interface boundary
6. deliverables
7. implementation checklist
8. completion definition
9. release-gate acceptance criteria if relevant

Also include these planning passes:

1. already implemented and verified
2. partially started but not closed
3. not started

Shared identifiers, contracts, or metadata families that multiple work packages depend on must be frozen before the package list branches into parallel tracks.

### Stage 5: Execution Skill Handoff

If the user wants the plan to be executable in one follow-up command, generate an execution skill.

That execution skill should:

1. point to the authoritative planning artifacts
2. restate the scope boundary and non-goals
3. define execution order
4. require reading the target docs before coding
5. require validation before marking items complete
6. block scope creep by forbidding unrelated edits
7. require final acceptance against the task list, not against vague impressions

If the repository will be executed by multiple AI workers or by one AI using a one-line prompt, also generate AI task cards.

Those task cards should:

1. expand the main parallel blocks into directly assignable AI work cards
2. keep the functional block as the primary execution unit
3. treat lanes only as assignment entry points
4. prefill scope, non-goals, constraints, acceptance, and default dispatch order
5. allow a user to invoke execution with one sentence such as:
   - Please use [executor-skill], execute lane-2.
6. remove the need for users to hand-write block references, ranges, or constraints each time

If the initiative will be executed by multiple agents in parallel, also generate a task-card status board.

That status board should:

1. list all task cards in one place
2. track `completed`, `in_progress`, and `not_started` states explicitly
3. include dispatch order by lane
4. let a coordinator pick the next AI assignment without re-reading the whole planning stack

## Mixed Model For AI Execution

When planning for AI-heavy execution, use this default model:

1. function-module first
   - parallel blocks are the real delivery units
   - examples: container layer, bridge mapping layer, industry core flow

2. lane-assisted collaboration
   - lanes are responsibility and handoff units
   - use them for multi-agent assignment, review boundaries, and conflict reduction

3. AI task-card expansion
   - each high-value parallel block should be expanded into a full-stack task card
   - each card should include server, admin, mobile, test, and docs expectations where relevant

4. one-line invocation
   - users should be able to start work with only a lane id or lane name
   - the executor should infer the current default task card from the planning artifacts

This model is preferable to pure frontend/backend splitting when a feature is only considered done after its data flow is closed across server, admin, and mobile.

## Decision Filters

Use these filters throughout planning:

### Continuity Filter

- Does this proposal continue the existing architecture, or secretly replace it?

### Boundary Filter

- Is this part of the current phase, or should it be deferred?

### Evidence Filter

- Is this item implemented, partially implemented, or merely described in docs?

### Reuse Filter

- Can this be reused directly, adapted by contract, or only cited as inspiration?

### Ownership Filter

- Can one owner type actually deliver this package without crossing three unrelated layers?

### Acceptance Filter

- Can we tell, from repo state and validation, whether this item is done?

## Suggested Artifact Structure

### 00-scope-and-guardrails.md

Include:

- initiative positioning
- source inputs
- goals
- non-goals
- inherited constraints
- critical assumptions
- deferred themes

### 01-architecture-breakdown.md

Include:

- system layers
- version continuity or phase continuity
- stable contracts
- duplication hotspots
- structural risks

### 02-research-findings.md

Include:

- validated code anchors
- reuse candidates
- adaptation notes
- rejected paths
- unanswered questions that block implementation

### 03-task-list.md

Include:

- work-package overview
- frozen interfaces first
- detailed packages
- checklist states
- final release gate
- mixed model note when relevant:
   - function-module first
   - lane-assisted collaboration
   - one-line AI execution expectation

### 04-execution-skill.md or a skill file

Include:

- how to invoke execution from one prompt
- documents to read first
- execution order
- prohibitions against drift
- verification requirements
- completion rules

### ai-fullstack-task-cards.md

Include when the execution model involves AI workers:

- default dispatch order by lane
- directly assignable task cards for the key parallel blocks
- auto-filled scope and non-goals
- full-stack expectations by surface
- completion rules that do not rely on user-written custom prompts

### ai-task-card-status-board.md

Include when multiple AI workers will execute against the planning stack:

- status table for all task cards
- per-lane dispatch board
- short notes on blockers or current handoff state
- explicit distinction between planning complete and execution complete

## Naming And Organization Conventions

Use consistent, explicit names.

Recommended patterns:

- folders: kebab-case
- release or initiative folders: version-or-theme based
- planning docs: numeric prefixes for execution order
- skill folders: concise capability names, not temporary task names

Examples:

- docs/plans/[initiative-slug]/00-scope-and-guardrails.md
- docs/plans/[initiative-slug]/01-architecture-breakdown.md
- docs/plans/[initiative-slug]/02-research-findings.md
- docs/plans/[initiative-slug]/03-task-list.md
- .github/skills/[initiative-slug]-executor/SKILL.md

If the repository already has a stronger convention, preserve it.

## What Not To Do

- Do not start by writing tasks before understanding the architecture.
- Do not merge unrelated strategic ideas into the current phase just because they are interesting.
- Do not mark work complete because a file exists.
- Do not create generic packages like improve stability or polish UX without naming the seam.
- Do not let research sprawl without turning it into decisions.
- Do not create an execution skill that is looser than the task list it is meant to enforce.

## Verification Checklist

Before finishing, confirm:

1. the architectural center is explicitly named
2. scope and non-goals are frozen
3. current repo state was checked against the plan
4. completed, partial, and not-started work are separated
5. shared interfaces are frozen before downstream tasks
6. oversized scope is deferred explicitly
7. each work package has real ownership and acceptance criteria
8. the execution skill can be invoked with one prompt
9. if AI execution is intended, one-line invocation is possible with lane-only input
10. if AI execution is intended, task cards prefill scope and constraints instead of requiring users to restate them
11. if multi-agent execution is intended, the status board allows dispatch without manual recomposition

## Output Expectation

The final result should let a user or agent say one sentence such as:

Use the planning stack for [initiative name] and execute against the task list without leaving scope.

After that single command, the next agent should know:

1. what to read first
2. what must not change
3. what to implement now
4. what to defer
5. how to verify completion

For full-stack work with lane-based executors, the preferred execution sentence should be as short as:

Please use <initiative>-executor, execute <lane-id>.

The planning stack should contain enough structure that the executor can infer the right full-stack task card, scope, and constraints without asking the user to restate them.