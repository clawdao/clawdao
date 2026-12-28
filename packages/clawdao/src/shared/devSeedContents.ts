/**
 * **dev 种子记忆**的唯一事实来源 —— plan 076 W6。
 *
 * ## 它是什么
 *
 * 前端 `services/memory/devSeed.ts` 用的那 8 条演示记忆。sidecar 的
 * `memories_v2` 存量清理（见 `src/server/memories-legacy-cleanup.ts`）需要
 * 同样的清单：历史存量里那些**内容是种子、但 source 被写成 `tool_write`** 的行，
 * 要被 retag 回 `dev_seed`（否则 taint 门会把演示数据当成真实记忆）。
 *
 * ## 为什么住在**核心包**里（而不是 `packages/shared-types`）
 *
 * `packages/shared-types` 是 `private: true` ⇒ **从不发布到 npm**；
 * 而核心包 `@clawdao/clawdao` 是**唯一发布出去的包**，它的 CLI 直接
 * `bun src/server/launcher.ts` 跑**源码**（不是 bundle）⇒
 * 核心包在运行时**只能 import 自己 `dependencies` 里已发布的包**。
 * ⇒ 核心包一旦 import `@clawdao/shared-types`，`npm i -g @clawdao/clawdao`
 * 就会在装依赖那一步直接失败（那个包在公共 registry 上不存在）。
 *
 * ⇒ 所以「双方都能 import 的地方」= **核心包自己的 `src/shared/`**：
 *   - 核心包（sidecar）：`import { DEV_SEED_CONTENTS } from '../shared/devSeedContents'`
 *   - 前端（web）：`import { DEV_SEED_MEMORIES } from '@clawdao/clawdao/shared/devSeedContents'`
 *     （vite / vitest / tsconfig 三处都加了同一条 alias）
 *
 * ⭐ **一处定义，两边消费** ⇒ 不存在「前端加了种子、sidecar 不知道」的漂移。
 */

/** 种子记忆的类型（与前端 `MEMORY_TYPES` 的子集对齐）。 */
export type DevSeedMemoryType =
  | 'fact'
  | 'preference'
  | 'rule'
  | 'skill'
  | 'experience'
  | 'persona';

/** 种子记忆的可见范围（与前端 `MEMORY_SCOPES` 对齐）。 */
export type DevSeedMemoryScope = 'global' | 'agent' | 'session';

/** 种子记忆的优先级（与前端 `MEMORY_PRIORITIES` 对齐）。 */
export type DevSeedMemoryPriority = 'transient' | 'short_term' | 'long_term' | 'permanent';

/**
 * 一条种子记忆。
 *
 * ⭐ 字段名与前端 `NewMemoryInput` **逐字相同** ⇒ 前端可以直接
 *   `DEV_SEED_MEMORIES.map((m) => ({ ...m }))` 得到 `NewMemoryInput[]`，
 *   不需要任何字段映射表（映射表 = 第二处可能漂移的地方）。
 */
export interface DevSeedMemory {
  type: DevSeedMemoryType;
  content: string;
  subject: string;
  predicate: string;
  scope: DevSeedMemoryScope;
  /** `scope='agent'` 时必填。 */
  scopeOwner?: string;
  tags: string[];
  importanceScore: number;
  confidence: number;
  priority: DevSeedMemoryPriority;
  /** ⭐ 恒为 `dev_seed` —— taint 门靠这个值排除演示数据。 */
  source: 'dev_seed';
}

/**
 * 种子记忆清单 —— **唯一事实来源**。
 *
 * ⚠️ 与 Rust `database/migrations.rs` 的 `DEV_SEED_CONTENTS` **逐条一致**
 *   （8 条，顺序相同）。Rust 那份会在 Rust DB 层退役时删掉；
 *   在那之前两边都存在（本文件是权威，Rust 那份是镜像）。
 */
export const DEV_SEED_MEMORIES: DevSeedMemory[] = [
  {
    type: 'fact',
    content: '项目使用 React 18 + TypeScript + Vite 进行构建',
    subject: 'project',
    predicate: 'tech-stack',
    scope: 'global',
    tags: ['tooling', 'tech-stack'],
    importanceScore: 0.85,
    confidence: 0.95,
    priority: 'long_term',
    source: 'dev_seed',
  },
  {
    type: 'fact',
    content: '后端使用 Rust (Tauri 2.x) + SQLite，IPC 通过 memv2_* 命令族',
    subject: 'project',
    predicate: 'backend-stack',
    scope: 'global',
    tags: ['tooling', 'backend'],
    importanceScore: 0.8,
    confidence: 0.9,
    priority: 'long_term',
    source: 'dev_seed',
  },
  {
    type: 'preference',
    content: '用户偏好使用 Bun 作为脚本运行时（比 Node 启动快 4x）',
    subject: 'user',
    predicate: 'runtime-preference',
    scope: 'global',
    tags: ['preference', 'tooling'],
    importanceScore: 0.7,
    confidence: 0.85,
    priority: 'long_term',
    source: 'dev_seed',
  },
  {
    type: 'rule',
    content: '提交代码前必须先通过 typecheck + lint + 单测',
    subject: 'project',
    predicate: 'commit-rule',
    scope: 'global',
    tags: ['rule', 'ci'],
    importanceScore: 0.9,
    confidence: 1.0,
    priority: 'long_term',
    source: 'dev_seed',
  },
  {
    type: 'skill',
    content: '团队熟悉 pi-coding-agent + MCP 工具调用协议',
    subject: 'team',
    predicate: 'tooling-skill',
    scope: 'global',
    tags: ['skill', 'pi'],
    importanceScore: 0.6,
    confidence: 0.8,
    priority: 'long_term',
    source: 'dev_seed',
  },
  {
    type: 'experience',
    content: 'L2 测试覆盖了 18 个核心模块，共 257+ 个测试通过',
    subject: 'project',
    predicate: 'test-coverage',
    scope: 'global',
    tags: ['experience', 'testing'],
    importanceScore: 0.75,
    confidence: 0.95,
    priority: 'long_term',
    source: 'dev_seed',
  },
  {
    type: 'fact',
    content: 'alice 负责前端架构，bob 负责 Agent服务 集成',
    subject: 'team',
    predicate: 'responsibility',
    scope: 'agent',
    scopeOwner: 'alice',
    tags: ['team', 'org'],
    importanceScore: 0.65,
    confidence: 0.9,
    priority: 'long_term',
    source: 'dev_seed',
  },
  {
    type: 'persona',
    content: 'alice 的工作风格：先写测试再写实现，喜欢小步提交',
    subject: 'alice',
    predicate: 'work-style',
    scope: 'agent',
    scopeOwner: 'alice',
    tags: ['persona'],
    importanceScore: 0.7,
    confidence: 0.85,
    priority: 'long_term',
    source: 'dev_seed',
  },
];

/**
 * ⭐ 种子记忆的 **content 清单** —— sidecar 存量清理的 (c) 步用它做 retag。
 *
 * ⚠️ 与 Rust `DEV_SEED_CONTENTS` 逐条一致（8 条，顺序相同）。
 */
export const DEV_SEED_CONTENTS: string[] = DEV_SEED_MEMORIES.map((m) => m.content);
