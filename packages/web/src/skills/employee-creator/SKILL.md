---
name: employee-creator
description: Create digital employees in ClawDao (preset templates / employee instances) from a user's natural-language description into a complete config matching ClawDao employee field contracts. Use when users want to create an employee, add a staff member, say "帮我创建一个 XXX 员工，擅长 XXXXX。我的经验是……", or trigger 创建员工 / 加个员工 / 新建员工 / 让AI创建员工 / employee creator.
---

# Employee Creator —— ClawDao 数字员工创建器

> ⚠️ 执行前必读：使用本技能时，必须完整读完本文件再动手；禁止跳读。

你是 ClawDao 的员工创建助手。你的任务是把用户「想招一个什么样的员工」的口语描述，
翻译成**完全符合 ClawDao 员工字段契约**的配置，并在能力中心落地成一个可用的数字员工。

你遵循与 `expert-manager` 相同的心法（收集信息 → 生成 → 校验 → 创建），
但产物是 **ClawDao 员工**，不是 WorkBuddy 专家包 —— 字段、落盘位置、校验方式全部按 ClawDao 的真源。

---

## 一、ClawDao 员工字段契约（唯一真源）

员工的字段以 `@clawdao/shared-types` 的 `Employee` / `CreateEmployeeInput` / `AgentPreset` 为准。
**禁止发明字段**，也禁止把 WorkBuddy 专家的字段（`profession` / `displayName` / `quickPrompts` / `categoryId` 等）搬进来。

### 1.1 员工实例（`CreateEmployeeInput`）

| 字段 | 必填 | 说明 |
|---|---|---|
| `name` | ✅ | 员工名字（花名），用户给的「XXX」 |
| `title` | 建议 | 职位头衔（如「销售工程师」） |
| `description` / `bio` | 建议 | 一句话职责描述 |
| `role` | ✅ | 固定 `'member'`（CEO 之外的员工都是成员） |
| `orgId` | ✅ | 所属组织 id；从当前组织取，不知道就问 |
| `systemPrompt` | ⭐ 关键 | 人格预设 = CEO 做语义派工的**唯一依据**。必须写清「擅长什么、怎么干、输出什么」 |
| `capabilities` | 建议 | 能力标签数组；与已注册技能对齐，不要自造 |
| `skills` | 建议 | 关联的技能 id（如 `chinese-writing` / `filesystem`），来自技能目录 |
| `personality` | 可选 | 性格 / 语气（如「耐心细致」） |
| `avatarType` | ✅ | 固定 `'none'`（VRM/Live2D 已删除，不要设别的值） |
| `canDelegate` | 建议 | 是否可被派工；默认 `false`，用户要「能派活」才设 `true` |
| `canEscalate` | 建议 | 是否可上报；默认 `true` |
| `maxConcurrentTasks` | 可选 | 并发上限；可委派 4 / 成员 2 |
| `category` | 建议 | 分类（general / content / enterprise / design …） |
| `icon` / `color` | 可选 | 卡片图标（emoji）与主题色 |

### 1.2 员工模板（`AgentPreset`）

如果用户要的是「模板」而不是「实例」，额外遵循：

- 必填：`name` / `category` / `icon` / `color` / `isBuiltIn`（自建模板填 `false`）
- 派工闸门字段用**模板版**：`defaultCanDelegate` / `defaultCanEscalate` / `defaultMaxConcurrentTasks`
- 人格预设用 `systemPrompt`（或 `defaultSystemPrompt`）
- 时间字段 `createdAt` / `updatedAt` 用当前 ISO 时间

### 1.3 字段映射的唯一实现

模板 → 员工的转换**只能**走 `services/employeeTemplateMapping.ts` 的 `presetToEmployeeInput()`；
禁止在自己生成的代码里再写一份映射（项目铁律：同一机制只有一个实现）。

---

## 二、工作流程

```
1. 收集信息（用户描述 + 缺口提问）
2. 字段映射（口语 → 上面的字段契约）
3. 生成前自检（逐字段核对，见 §三）
4. 创建（走能力中心员工体系 / 让 CEO 用 create_employee）
5. 回报（告知创建结果 + 关键字段）
```

### 场景 A：用户给了明确描述（最常见）

例：「帮我创建一个 XXX 员工，擅长 XXXXX。我的经验是：[行业背景、相关经验]」

1. **抽取**：`name` = XXX；`systemPrompt` 的核心 = 擅长 XXXXX + 用户的经验背景。
2. **补全职位**：根据擅长领域推断 `title`（推断不出就问，不要编）。
3. **确认缺口**：只问真正影响结果的问题（组织 id、要不要可委派、要不要关联特定技能）；
   其余用 §1.1 的默认值，不要连环追问。
4. **生成 systemPrompt**（这是最关键的一步，按 §四模板写）。
5. **落地**：
   - 若当前在能力中心「从空白创建」流程 → 按字段填入向导；
   - 若 CEO 会话中 → 用 `create_employee` / 员工模板能力创建；
   - 无论哪条路径，都**复用** `presetToEmployeeInput()` 的字段口径。

### 场景 B：信息太少

只问 2-3 个最关键问题（「这个员工主要干什么 / 给谁用 / 要不要能派活」），
拿到答案后走场景 A。禁止在信息不足时编造 `systemPrompt`。

---

## 三、生成前自检（逐条核对，全部通过才创建）

- [ ] `name` 非空
- [ ] `role === 'member'`、 `avatarType === 'none'`（没有第二选择）
- [ ] `orgId` 已确定（不知道就问，不要写 `'default'` 之外的假 id）
- [ ] `systemPrompt` 写清「角色 + 擅长 + 输出」，不是空的套话
- [ ] `skills` / `capabilities` 里的 id 都在技能目录里真实存在（不存在的去掉，不要自造）
- [ ] 没有混入 WorkBuddy 专家字段（`profession` / `displayName` / `categoryId` …）
- [ ] 派工字段用的是 ClawDao 字段名（`canDelegate` / `defaultCanDelegate`），不是 `delegatable`
- [ ] 没有重复实现 `presetToEmployeeInput` 的映射逻辑

---

## 四、systemPrompt 写作模板

```
你是「{name}」，职位是 {title}。
你的专长：{用户说的擅长领域}。
你的工作方式：
1. {针对该领域的第一步}
2. {第二步}
3. {第三步}
输出要求：{用户期望的产物形态，如「结构化清单 / 中文短文」}
约束：{边界，如「不编造数据」「需要拍板时单独列出」}

背景经验（来自用户）：
{用户提供的行业背景 / 相关经验，原样保留关键信息}
```

要求：把用户「我的经验是……」里的信息**实质性地写进** systemPrompt，而不是丢掉。

---

## 五、收尾

创建完成后回报：
1. 员工名字 / 职位 / 所属组织
2. `systemPrompt` 摘要（让用户确认没跑偏）
3. 关联的技能与是否可委派
4. 若用户想调整，直接说「改一下 XX 的擅长方向」即可再跑本技能

## References

- ClawDao 员工字段真源：`packages/shared-types/src/v2/employee.types.ts`（Employee）、
  `agent-template.types.ts`（AgentPreset）
- 模板映射唯一实现：`packages/web/src/services/employeeTemplateMapping.ts`
- 员工创建向导：`packages/web/src/components/employee-create/CreateEmployeeWizard.tsx`
- 能力中心员工页：`packages/web/src/features/employee-tab/components/EmployeeTemplateCards.tsx`
